// models/Ride.js
const mongoose = require('mongoose')

const rideSchema = new mongoose.Schema({
    rider: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true,
    },
    driver: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
    },
    vehicle: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Vehicle',
    },
    pickupLocation: {
        address: { type: String, required: true },
        coordinates: {
            type: [Number], // [longitude, latitude]
            required: true,
        }
    },
    dropLocation: {
        address: { type: String, required: true },
        coordinates: {
            type: [Number],
            required: true,
        }
    },
    vehicleTypeRequested: {
        type: String,
        enum: ["bike", "rickshaw", "car", "van"],
        required: true,
    },
    distanceKm: {
        type: Number,
    },
    estimatedDurationMin: {
        type: Number,
    },
    fareRangeMin: {
        type: Number,
    },
    fareRangeMax: {
        type: Number,
    },

    // NEW: the operating-cost floor of this trip at the time of the estimate
    // (whole rupees). The shown minimum was never below it.
    floor: {
        type: Number,
        min: 0,
    },

    // NEW: true when the floor had to raise the shown minimum.
    // Where it happens often, the fare rates are too low (the admin can see this later).
    floorApplied: {
        type: Boolean,
    },

    // NEW: where the fare range came from: 'rules' (Settings) or 'ai' (task E).
    // Rides made before Option F have no value here.
    fareSource: {
        type: String,
        enum: ['ai', 'rules'],
    },

    finalFare: {
        type: Number,
    },
    status: {
        type: String,
        enum: ["requested", "accepted", "arriving", "in-progress", "completed", "cancelled"],
        default: "requested",
    },
    otp: {
        type: String,
    },
    acceptedAt: {
        type: Date,
    },
    allowSharing: {
        type: Boolean,
        default: false,
    },
    isPooled: {
        type: Boolean,
        default: false,
    },
    pooledRiders: [{
        rider: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        pickupLocation: {
            address: String,
            coordinates: [Number]
        },
        dropLocation: {
            address: String,
            coordinates: [Number]
        },
        fareShare: Number,
    }],
    cancelledBy: {
        type: String,
        enum: ["rider", "driver", null],
        default: null,
    },
    cancellationFee: {
        type: Number,
        default: 0,
    },

    // NEW: what happened to the cancellation fee. The app does not take money,
    // so the rider pays the driver directly and the driver confirms:
    //   none      = no fee was charged (the default)
    //   pending   = a fee is owed and not yet confirmed by the driver
    //   confirmed = the driver said "Received"
    // The confirm step itself (endpoint, socket message, complaint) is task G.
    cancellationFeeStatus: {
        type: String,
        enum: ['none', 'pending', 'confirmed'],
        default: 'none',
    },

    // NEW: drivers who already had their turn for this ride. A driver lands here
    // when they decline OR when the countdown runs out without an answer.
    // Matching skips these drivers, so nobody is offered the same ride twice.
    // select: false means normal queries do NOT return this list, so riders
    // and drivers never see other drivers' ids. To read it we must ask on
    // purpose: .select('+declinedBy') (matchingService does that).
    declinedBy: {
        type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
        default: [],
        select: false,
    },
}, { timestamps: true })

rideSchema.index({ 'pickupLocation.coordinates': '2dsphere' })

module.exports = mongoose.model('Ride', rideSchema)