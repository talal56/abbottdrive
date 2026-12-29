// controllers/rideController.js
const crypto = require('crypto')
const mongoose = require('mongoose')
const Ride = require('../models/Ride')
const User = require('../models/User')
const Vehicle = require('../models/Vehicle')
const DriverStatus = require('../models/DriverStatus')
const osrmService = require('../services/osrmService')
const fareService = require('../services/fareService')
const matchingService = require('../services/matchingService')
const settingsService = require('../services/settingsService') // NEW: cancellation values now come from Settings

const VEHICLE_TYPES = ['bike', 'rickshaw', 'car', 'van']
// FIXED: CANCEL_GRACE_MS and CANCEL_FEE were removed from this file.
// The grace time and the fee now live in Settings (settings.cancellation),
// so the admin can change them.

// The only allowed order of statuses. A driver can move a ride one step forward.
const NEXT_STATUS = {
    accepted: 'arriving',
    arriving: 'in-progress',
    'in-progress': 'completed',
}

// Checks a location object: { address: "text", coordinates: [lng, lat] }
const isValidPoint = (loc) => {
    if (!loc || typeof loc.address !== 'string' || loc.address.trim() === '') return false
    if (!Array.isArray(loc.coordinates) || loc.coordinates.length !== 2) return false
    const [lng, lat] = loc.coordinates
    return typeof lng === 'number' && typeof lat === 'number' &&
        lng >= -180 && lng <= 180 && lat >= -90 && lat <= 90
}

// ---------------------------------------------------------------
// NEW. Helper: turn a fare or settings problem into a clear answer.
// fareService and settingsService give their errors a short "code".
// It returns true if it already sent the answer, so the caller can stop:
//     if (sendFareError(err, res)) return
// Details go to the server log, the rider gets only a short safe message.
// ---------------------------------------------------------------
const sendFareError = (err, res) => {
    // The vehicle type is switched off in this city (for example rickshaw)
    if (err.code === 'VEHICLE_DISABLED') {
        res.status(400).json({ error: 'This vehicle type is not available in your city' })
        return true
    }
    // The vehicle type does not exist
    if (err.code === 'VEHICLE_UNKNOWN') {
        res.status(400).json({ error: 'Invalid vehicle type' })
        return true
    }
    // The trip cannot be priced, for example pickup and drop-off are the same place (distance 0)
    if (err.code === 'FARE_BAD_INPUT') {
        console.warn('Fare input problem:', err.message)
        res.status(400).json({ error: 'A fare cannot be worked out for this trip. Check the pickup and drop-off points' })
        return true
    }
    // The Settings or the reference vehicle profile are missing: a server problem, not the rider's
    if (['SETTINGS_MISSING', 'SETTINGS_BAD_CITY', 'PROFILE_MISSING', 'PROFILE_BAD_TYPE'].includes(err.code)) {
        console.error('Settings problem:', err.message) // the seed hint stays in the server log
        res.status(503).json({ error: 'Fares are not available right now. Please try again later' })
        return true
    }
    return false
}

// ---------------------------------------------------------------
// NEW. Real-time helpers. The database change is ALREADY saved when we
// call them, so a socket problem must never turn a good request into an
// error. That is why each one has its own try/catch and never throws.
// "io" is the Socket.io server (req.app.get('io'), set in app.js, step 7).
// Room names: ride:<id> (rider + driver of one ride), user:<id> (one person).
// ---------------------------------------------------------------
const rideRoom = (rideId) => `ride:${rideId}`

// A driver won the ride. Tell everyone who needs to know.
const announceAccepted = async (io, ride, vehicle, driverId) => {
    try {
        const room = rideRoom(ride._id)

        // 1) Stop the countdown and tell the other drivers "ride taken"
        matchingService.closeOffers(io, ride._id.toString(), 'taken', driverId)

        // 2) Put the rider's and the driver's sockets in the ride room, so
        //    ride:status and driver:location reach them without waiting for
        //    ride:join (helps on weak networks). ride:join is still used after a reconnect.
        io.in(`user:${ride.rider}`).socketsJoin(room)
        io.in(`user:${driverId}`).socketsJoin(room)

        // 3) Tell the rider. The OTP goes ONLY here, to the rider's own room.
        //    We pick the fields one by one: no driver phone, no internal lists.
        const driver = await User.findById(driverId).select('name')
        io.to(`user:${ride.rider}`).emit('ride:accepted', {
            ride: {
                id: ride._id,
                status: ride.status,
                otp: ride.otp,
                pickupLocation: ride.pickupLocation,
                dropLocation: ride.dropLocation,
                vehicleTypeRequested: ride.vehicleTypeRequested,
                distanceKm: ride.distanceKm,
                estimatedDurationMin: ride.estimatedDurationMin,
                fareRangeMin: ride.fareRangeMin,
                fareRangeMax: ride.fareRangeMax,
                acceptedAt: ride.acceptedAt,
            },
            driver: { id: driverId, name: driver ? driver.name : null },
            vehicle: {
                model: vehicle.model,
                vehicleType: vehicle.vehicleType,
                registrationNumber: vehicle.registrationNumber, // empty for "applied" vehicles
            },
        })

        // 4) Status event for the ride room
        io.to(room).emit('ride:status', {
            rideId: ride._id,
            status: ride.status,
            at: new Date().toISOString(),
        })
    } catch (err) {
        console.error('announceAccepted error:', err.message)
    }
}

// The status changed (arriving, in-progress, completed, cancelled).
// When the ride is over, everyone leaves the room.
const announceStatus = (io, ride, extra = {}) => {
    try {
        const room = rideRoom(ride._id)
        io.to(room).emit('ride:status', {
            rideId: ride._id,
            status: ride.status,
            at: new Date().toISOString(),
            ...extra,
        })
        if (ride.status === 'completed' || ride.status === 'cancelled') {
            io.in(room).socketsLeave(room)
        }
    } catch (err) {
        console.error('announceStatus error:', err.message)
    }
}

// ---------------------------------------------------------------
// RIDER: request a ride
// ---------------------------------------------------------------
const createRide = async (req, res) => {
    try {
        const { pickupLocation, dropLocation, vehicleTypeRequested, allowSharing } = req.body

        if (!isValidPoint(pickupLocation) || !isValidPoint(dropLocation)) {
            return res.status(400).json({ error: 'Valid pickupLocation and dropLocation are required' })
        }
        if (!VEHICLE_TYPES.includes(vehicleTypeRequested)) {
            return res.status(400).json({ error: 'Invalid vehicle type' })
        }

        // 1) Road distance and time from OSRM
        const routeInfo = await osrmService.getRoute(pickupLocation.coordinates, dropLocation.coordinates)

        // 2) FIXED: fare range from Settings, with the operating-cost floor.
        //    It can refuse a switched-off vehicle type (rickshaw), see sendFareError in the catch below.
        const fareEstimate = await fareService.calculateFare({
            distanceKm: routeInfo.distanceKm,
            durationMin: routeInfo.durationMin,
            vehicleType: vehicleTypeRequested,
        })

        // 3) Save the ride
        const newRide = await Ride.create({
            rider: req.user.id,
            pickupLocation,
            dropLocation,
            vehicleTypeRequested,
            distanceKm: routeInfo.distanceKm,
            estimatedDurationMin: routeInfo.durationMin,
            fareRangeMin: fareEstimate.min,
            fareRangeMax: fareEstimate.max,
            floor: fareEstimate.floor,                 // NEW
            floorApplied: fareEstimate.floorApplied,   // NEW
            fareSource: fareEstimate.fareSource,       // NEW: 'rules' until the AI service exists
            allowSharing: allowSharing === true,
            status: 'requested',
        })

        // 4) FIXED: was only a list of nearby drivers. Now we OFFER the ride:
        //    ride:request goes to the nearest 3 drivers with a countdown
        //    (see matchingService.startDispatch).
        //    nearbyDrivers is now the list of drivers who got the first offer.
        let nearbyDrivers = []
        const io = req.app.get('io') // NEW: the Socket.io server (set in app.js, step 7)

        if (io) {
            try {
                nearbyDrivers = await matchingService.startDispatch(io, newRide)
            } catch (dispatchErr) {
                // The ride IS saved, so we do not answer with an error.
                // [TO CONFIRM] a ride whose dispatch failed stays "requested".
                console.error('startDispatch error:', dispatchErr)
            }
        } else {
            // NEW: no socket server yet (before step 7): behave like before
            nearbyDrivers = await matchingService.findNearbyDrivers(
                pickupLocation.coordinates,
                vehicleTypeRequested
            )
        }

        res.status(201).json({ ride: newRide, fareEstimate, nearbyDrivers })
    } catch (err) {
        // NEW: a clear answer for a switched-off vehicle type, a trip that cannot be priced,
        // or missing Settings. If it is something else, we fall through to the normal 500.
        if (sendFareError(err, res)) return

        console.error('createRide error:', err)
        res.status(500).json({ error: 'Failed to create ride' })
    }
}

// ---------------------------------------------------------------
// RIDER or DRIVER of this ride (or admin): view a ride
// ---------------------------------------------------------------
const getRideById = async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ error: 'Invalid ride id' })
        }

        const ride = await Ride.findById(req.params.id)
            .populate('rider', 'name phone')
            .populate('driver', 'name phone')
            .populate('vehicle')

        if (!ride) {
            return res.status(404).json({ error: 'Ride not found' })
        }

        const userId = req.user.id
        const isRider = ride.rider._id.toString() === userId
        const isDriver = ride.driver && ride.driver._id.toString() === userId
        const isAdmin = req.user.roles.includes('admin')

        if (!isRider && !isDriver && !isAdmin) {
            return res.status(403).json({ error: 'Not authorized to view this ride' })
        }

        const data = ride.toObject()
        // The OTP is for the RIDER to tell the driver. The driver must never see it,
        // otherwise they could start the ride without meeting the rider.
        if (!isRider) {
            delete data.otp
        }

        res.status(200).json({ ride: data })
    } catch (err) {
        console.error('getRideById error:', err)
        res.status(500).json({ error: 'Failed to fetch ride' })
    }
}

// ---------------------------------------------------------------
// DRIVER: accept a requested ride
// ---------------------------------------------------------------
const acceptRide = async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ error: 'Invalid ride id' })
        }

        const driverId = req.user.id

        // The driver must be verified by an admin
        const driver = await User.findById(driverId)
        if (!driver || !driver.isDriverVerified) {
            return res.status(403).json({ error: 'Driver is not verified' })
        }

        // FIXED: load ALL approved vehicles of this driver (was findOne),
        // because a driver may have more than one.
        const approvedVehicles = await Vehicle.find({ driver: driverId, status: 'approved' })
        if (approvedVehicles.length === 0) {
            return res.status(403).json({ error: 'No approved vehicle found' })
        }

        // FIXED: keep only the vehicles allowed to work today.
        // canTakeRides() (in Vehicle.js) also checks the registration
        // deadline of "applied" vehicles, the same rule used everywhere else.
        const workingVehicles = approvedVehicles.filter((v) => v.canTakeRides())
        if (workingVehicles.length === 0) {
            return res.status(403).json({ error: 'Your vehicle registration deadline has passed. Add your registration number to accept rides' })
        }

        // FIXED: also load "declinedBy". It is hidden from normal queries
        // (select: false in Ride.js), so we ask for it on purpose with "+declinedBy".
        const ride = await Ride.findById(req.params.id).select('+declinedBy')
        if (!ride) {
            return res.status(404).json({ error: 'Ride not found' })
        }
        if (ride.rider.toString() === driverId) {
            return res.status(400).json({ error: 'You cannot accept your own ride' })
        }

        // NEW: a driver who already had their turn (declined, or the countdown
        // ran out) can no longer accept this ride. The list is in the DATABASE,
        // so this check still works after a server restart.
        // The "|| []" protects rides created before the field existed.
        const alreadyHadTurn = (ride.declinedBy || []).some((id) => id.toString() === driverId)
        if (alreadyHadTurn) {
            return res.status(409).json({ error: 'This ride is no longer available' })
        }

        // FIXED: pick the working vehicle whose type matches the ride
        const vehicle = workingVehicles.find((v) => v.vehicleType === ride.vehicleTypeRequested)
        if (!vehicle) {
            return res.status(400).json({ error: 'Your vehicle type does not match this ride' })
        }

        // 4-digit pickup code, made with a secure random generator
        const otp = String(crypto.randomInt(1000, 10000))

        // One atomic update: it only works if the ride is STILL "requested".
        // If two drivers tap accept together, only the first one succeeds.
        // (UNCHANGED: the timeout in matchingService uses the same rule,
        // so a late accept and a timeout can never both win.)
        const updated = await Ride.findOneAndUpdate(
            { _id: ride._id, status: 'requested' },
            { driver: driverId, vehicle: vehicle._id, status: 'accepted', otp, acceptedAt: new Date() },
            { returnDocument: 'after' }
        )
        if (!updated) {
            return res.status(409).json({ error: 'This ride is no longer available' })
        }

        // Mark the driver as busy so they are not matched to other rides
        await DriverStatus.findOneAndUpdate({ driver: driverId }, { currentRide: updated._id })

        // NEW: real-time. Tell the rider (ride:accepted, ride:status), join both
        // to the ride room, and tell the other drivers the ride is taken.
        // announceAccepted never throws, so the accept always succeeds.
        const io = req.app.get('io')
        if (io) {
            await announceAccepted(io, updated, vehicle, driverId)
        }

        const data = updated.toObject()
        delete data.otp // the driver does not get the OTP
        res.status(200).json({ ride: data })
    } catch (err) {
        console.error('acceptRide error:', err)
        res.status(500).json({ error: 'Failed to accept ride' })
    }
}

// ---------------------------------------------------------------
// DRIVER: move the ride forward: arriving -> in-progress -> completed
// ---------------------------------------------------------------
const updateRideStatus = async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ error: 'Invalid ride id' })
        }

        const { status, otp } = req.body
        const ride = await Ride.findById(req.params.id)

        if (!ride) {
            return res.status(404).json({ error: 'Ride not found' })
        }
        // Only the driver assigned to this ride may change its status
        if (!ride.driver || ride.driver.toString() !== req.user.id) {
            return res.status(403).json({ error: 'Not authorized to update this ride' })
        }
        // The new status must be exactly the next step
        if (NEXT_STATUS[ride.status] !== status) {
            return res.status(400).json({ error: `Ride is "${ride.status}", cannot change it to "${status}"` })
        }
        // Starting the trip needs the rider's OTP
        if (status === 'in-progress' && otp !== ride.otp) {
            return res.status(400).json({ error: 'Wrong OTP' })
        }

        // NEW: work out the REAL final fare BEFORE we change anything.
        // If it fails (for example Settings are missing), we stop here and nothing
        // is saved: the ride stays "in-progress" and the driver can try again.
        // This avoids a completed ride with no valid fare.
        let fare = null
        if (status === 'completed') {
            try {
                fare = await fareService.calculateFinalFare({
                    fareRangeMin: ride.fareRangeMin,
                    fareRangeMax: ride.fareRangeMax,
                    distanceKm: ride.distanceKm,
                    vehicleType: ride.vehicleTypeRequested,
                })
            } catch (fareErr) {
                console.error(`Final fare error for ride ${ride._id}:`, fareErr)
                return res.status(503).json({ error: 'The final fare could not be worked out. Please try again' })
            }
        }

        ride.status = status

        if (status === 'completed') {
            // FIXED: was a placeholder (the low end of the range).
            // Now: the median of the stored range, raised to the operating-cost floor.
            ride.finalFare = fare.finalFare
            // The driver is free again
            await DriverStatus.findOneAndUpdate({ driver: req.user.id }, { currentRide: null })
        }

        await ride.save()

        // NEW: real-time. Everyone in the ride room gets ride:status.
        // The OTP is never part of this event.
        const io = req.app.get('io')
        if (io) {
            announceStatus(io, ride)
        }

        const data = ride.toObject()
        delete data.otp
        res.status(200).json({ ride: data })
    } catch (err) {
        console.error('updateRideStatus error:', err)
        res.status(500).json({ error: 'Failed to update ride' })
    }
}

// ---------------------------------------------------------------
// RIDER or DRIVER: cancel a ride that has not started yet
// PATCH /api/rides/:id/cancel
// Body (optional): { "confirmFee": true }
//   NEW: if a cancellation fee applies, the rider must agree to it first.
//   The first call without confirmFee answers 409 with the fee and does NOT
//   cancel. The app shows "Cancelling costs Rs X. You will pay the driver
//   directly", and sends the request again with confirmFee: true.
// ---------------------------------------------------------------
const cancelRide = async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) {
            return res.status(400).json({ error: 'Invalid ride id' })
        }

        const ride = await Ride.findById(req.params.id)
        if (!ride) {
            return res.status(404).json({ error: 'Ride not found' })
        }

        const userId = req.user.id
        const isRider = ride.rider.toString() === userId
        const isDriver = ride.driver && ride.driver.toString() === userId

        if (!isRider && !isDriver) {
            return res.status(403).json({ error: 'Not authorized to cancel this ride' })
        }

        // A ride that is in progress, finished or already cancelled cannot be cancelled
        if (!['requested', 'accepted', 'arriving'].includes(ride.status)) {
            return res.status(400).json({ error: `A ${ride.status} ride cannot be cancelled` })
        }

        // NEW: remember if nobody had accepted yet (drivers may still be holding the request)
        const wasRequested = ride.status === 'requested'

        // Fee rule: only the RIDER pays, only after a driver accepted,
        // and only after the grace period has passed.
        // FIXED: the grace time and the fee come from Settings now (were constants).
        // Settings are read only when a fee could apply, so cancelling a ride that
        // nobody accepted never depends on Settings.
        let fee = 0
        if (isRider && ride.acceptedAt) {
            const settings = await settingsService.getSettings()
            const graceMs = settings.cancellation.graceSec * 1000
            if (Date.now() - ride.acceptedAt.getTime() > graceMs) {
                fee = settings.cancellation.fee
            }
        }

        // NEW: a fee applies but the rider has not agreed yet. Nothing is changed.
        const confirmFee = (req.body || {}).confirmFee === true
        if (fee > 0 && !confirmFee) {
            return res.status(409).json({
                error: 'A cancellation fee applies. Send confirmFee: true to cancel',
                code: 'FEE_CONFIRMATION_REQUIRED',
                cancellationFee: fee,
            })
        }

        // Free the driver if one was assigned
        if (ride.driver) {
            await DriverStatus.findOneAndUpdate({ driver: ride.driver }, { currentRide: null })
        }

        ride.status = 'cancelled'
        ride.cancelledBy = isRider ? 'rider' : 'driver'
        ride.cancellationFee = fee
        // NEW: a fee is owed and the driver has not confirmed it yet.
        // The app does not take money: the rider pays the driver directly (task G adds the confirm step).
        ride.cancellationFeeStatus = fee > 0 ? 'pending' : 'none'
        await ride.save()

        // NEW: real-time
        const io = req.app.get('io')
        if (io) {
            try {
                // Nobody accepted yet: stop the countdown, tell the drivers who hold the request
                if (wasRequested) {
                    matchingService.closeOffers(io, ride._id.toString(), 'cancelled')
                }
            } catch (offerErr) {
                console.error('closeOffers error:', offerErr.message)
            }
            // Tell the ride room (the other person) and close the room
            announceStatus(io, ride, { cancelledBy: ride.cancelledBy })
        }

        const data = ride.toObject()
        if (!isRider) delete data.otp
        res.status(200).json({ ride: data })
    } catch (err) {
        // NEW: if the Settings could not be read, say so clearly (nothing was changed)
        if (sendFareError(err, res)) return

        console.error('cancelRide error:', err)
        res.status(500).json({ error: 'Failed to cancel ride' })
    }
}

module.exports = { createRide, getRideById, acceptRide, updateRideStatus, cancelRide }