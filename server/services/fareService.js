// services/fareService.js
// Works out the fare RANGE (min and max) for a trip, the operating-cost FLOOR,
// and the real final fare at completion.
//
// FIXED: the rates are no longer hardcoded here. They come from Settings
// (services/settingsService.js), and the admin can change them.
//
// The file has TWO kinds of functions:
//   1) PURE functions (computeFare, computeFloor, computeFinalFare):
//      numbers in, numbers out. They never touch the database, so the boundary
//      tests (step 8) can run without MongoDB.
//   2) ASYNC functions (calculateFare, calculateFinalFare): they load the
//      Settings and the reference vehicle profile, then call the pure ones.
//
// Analogy: the pure functions are the calculator. The async functions are the
// clerk who reads the price board (Settings), puts the numbers into the
// calculator, and gives you the answer.
//
// The AI service comes in task E. Until then every fare has fareSource 'rules'.

const settingsService = require('./settingsService')

// ---------------------------------------------------------------
// NEW. Helper: make an error with a short code (same idea as settingsService)
// ---------------------------------------------------------------
const makeError = (code, message) => {
    const err = new Error(message)
    err.code = code
    return err
}

// ---------------------------------------------------------------
// NEW. Helper: a number that is real and greater than 0
// ---------------------------------------------------------------
const isPositive = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0

// ---------------------------------------------------------------
// NEW. Rounding helpers. "step" is the rounding step from Settings (for
// example 10 rupees).
//   roundToStep: nearest step.   273.6 with step 10 becomes 270
//   ceilToStep : always UP.      251 with step 10 becomes 260
// The floor is rounded UP, so rounding can never push it below the real cost.
// The small 1e-9 stops tiny computer errors (250.00000000001) from jumping a step.
// ---------------------------------------------------------------
const roundToStep = (amount, step) => Math.round(amount / step) * step
const ceilToStep = (amount, step) => Math.ceil(amount / step - 1e-9) * step

// ---------------------------------------------------------------
// NEW. Helper: which fuel price does a fuel type use?
// A hybrid uses the petrol price (decision for this task).
// ---------------------------------------------------------------
const fuelPriceFor = (fuelType, fuelPrices) => {
    if (fuelType === 'petrol' || fuelType === 'hybrid') return fuelPrices.petrolPerLitre
    if (fuelType === 'cng') return fuelPrices.cngPerKg
    if (fuelType === 'ev') return fuelPrices.electricityPerKwh
    throw makeError('FARE_BAD_INPUT', `Unknown fuel type "${fuelType}"`)
}

// ---------------------------------------------------------------
// NEW. PURE. The middle of the range, rounded to the rounding step.
// Both ends are multiples of the step, so the result is always between them.
// ---------------------------------------------------------------
const computeMedian = (min, max, roundTo) => roundToStep((min + max) / 2, roundTo)

// ---------------------------------------------------------------
// NEW. PURE. The operating-cost floor: the least a trip may cost so the
// driver is not paid below the estimated running cost.
//   fuelCost = distanceKm / kmPerUnit x fuel price
//   floor    = max(minFare, fuelCost + distanceKm x maintenancePerKm + fixedAllowance)
// then rounded UP to the rounding step.
// It leaves out depreciation, financing and idle time (as the proposal says),
// so it is NOT a guarantee of profit.
//
// Input : { distanceKm, fares, fuelPrices, profile, roundTo }
//   fares   = Settings.vehicles[type]   (minFare, maintenancePerKm, fixedAllowance)
//   profile = a VehicleProfile          (fuelType, kmPerUnit)
// Output: { floor, fuelCost }  (floor in whole rupees, fuelCost for logging)
// ---------------------------------------------------------------
const computeFloor = ({ distanceKm, fares, fuelPrices, profile, roundTo }) => {
    if (!isPositive(distanceKm)) {
        throw makeError('FARE_BAD_INPUT', 'distanceKm must be a number greater than 0')
    }
    if (!profile || !isPositive(profile.kmPerUnit)) {
        throw makeError('FARE_BAD_INPUT', 'The vehicle profile needs a kmPerUnit greater than 0')
    }

    const fuelCost = (distanceKm / profile.kmPerUnit) * fuelPriceFor(profile.fuelType, fuelPrices)
    const runningCost = fuelCost + (distanceKm * fares.maintenancePerKm) + fares.fixedAllowance

    // The floor is never lower than the minimum fare of the vehicle type
    const floor = ceilToStep(Math.max(fares.minFare, runningCost), roundTo)

    return { floor, fuelCost }
}

// ---------------------------------------------------------------
// NEW. PURE. The fare range for an estimate.
//   1) rule fare  = baseFare + distanceKm x perKm + durationMin x perMin
//   2) raw range  = rule fare x lowerFactor  to  rule fare x upperFactor (rounded)
//   3) floor      = computeFloor(...)
//   4) shown min  = max(raw min, floor)       never below the floor
//   5) shown max  = max(raw max, shown min)   never below the shown min
//   6) floorApplied = true when the floor had to raise the minimum
//
// Input : { distanceKm, durationMin, fares, fareRange, fuelPrices, profile }
// Output: { min, max, median, floor, floorApplied, fareSource }
// ---------------------------------------------------------------
const computeFare = ({ distanceKm, durationMin, fares, fareRange, fuelPrices, profile }) => {
    if (!isPositive(distanceKm)) {
        throw makeError('FARE_BAD_INPUT', 'distanceKm must be a number greater than 0')
    }
    if (!isPositive(durationMin)) {
        throw makeError('FARE_BAD_INPUT', 'durationMin must be a number greater than 0')
    }

    const { lowerFactor, upperFactor, roundTo } = fareRange

    // 1) Rule fare
    const ruleFare = fares.baseFare + (distanceKm * fares.perKm) + (durationMin * fares.perMin)

    // 2) Raw range
    const rawMin = roundToStep(ruleFare * lowerFactor, roundTo)
    const rawMax = roundToStep(ruleFare * upperFactor, roundTo)

    // 3) Floor
    const { floor } = computeFloor({ distanceKm, fares, fuelPrices, profile, roundTo })

    // 4) and 5) The two guarantees
    const min = Math.max(rawMin, floor)
    const max = Math.max(rawMax, min)

    return {
        min,
        max,
        median: computeMedian(min, max, roundTo),
        floor,
        floorApplied: rawMin < floor, // the floor raised the minimum
        fareSource: 'rules',          // 'ai' comes in task E
    }
}

// ---------------------------------------------------------------
// NEW. PURE. The real final fare at completion.
//   finalFare = the MEDIAN of the stored range, raised to the floor if lower
// The floor is worked out again with the vehicle profile it is given, so the
// driver is protected even if the profile differs from the one used at the estimate.
// NOTE: if the floor is higher than the stored maximum, the final fare is the
// floor, so it can be above the range the rider saw. That is intended: the
// driver is never paid below the running cost.
//
// Input : { fareRangeMin, fareRangeMax, distanceKm, fares, fareRange, fuelPrices, profile }
// Output: { finalFare, floor, floorApplied }
// ---------------------------------------------------------------
const computeFinalFare = ({ fareRangeMin, fareRangeMax, distanceKm, fares, fareRange, fuelPrices, profile }) => {
    if (!isPositive(fareRangeMin) || !isPositive(fareRangeMax) || fareRangeMax < fareRangeMin) {
        throw makeError('FARE_BAD_INPUT', 'The stored fare range is not valid')
    }

    const { roundTo } = fareRange
    const median = computeMedian(fareRangeMin, fareRangeMax, roundTo)
    const { floor } = computeFloor({ distanceKm, fares, fuelPrices, profile, roundTo })

    return {
        finalFare: Math.max(median, floor),
        floor,
        floorApplied: median < floor,
    }
}

// ---------------------------------------------------------------
// NEW. Helper for the async functions: load everything the pure functions need.
// ---------------------------------------------------------------
const loadContext = async (vehicleType, city) => {
    const settings = await settingsService.getSettings(city)

    // An unknown vehicle type (not bike, rickshaw, car or van)
    const fares = settings.vehicles && settings.vehicles[vehicleType]
    if (!fares) {
        throw makeError('VEHICLE_UNKNOWN', `No fare settings for vehicle type "${vehicleType}"`)
    }

    // The reference profile gives fuelType and kmPerUnit until Vehicle is linked
    // to VehicleProfile (task G)
    const profile = await settingsService.getReferenceProfile(vehicleType)

    return { settings, fares, profile }
}

// ---------------------------------------------------------------
// Main function: called by rideController.createRide
// Input : { distanceKm, durationMin, vehicleType, city (optional) }
// Output: { min, max, median, floor, floorApplied, fareSource } in whole rupees
// FIXED: it still returns min and max like before, so createRide keeps working.
// Errors (each has error.code):
//   VEHICLE_DISABLED  the type is switched off in this city (for example rickshaw)
//   VEHICLE_UNKNOWN, SETTINGS_MISSING, PROFILE_MISSING, FARE_BAD_INPUT
// ---------------------------------------------------------------
const calculateFare = async ({ distanceKm, durationMin, vehicleType, city }) => {
    const { settings, fares, profile } = await loadContext(vehicleType, city)

    // A switched-off vehicle type cannot be estimated
    if (!fares.enabled) {
        throw makeError('VEHICLE_DISABLED', `Vehicle type "${vehicleType}" is not available in this city`)
    }

    return computeFare({
        distanceKm,
        durationMin,
        fares,
        fareRange: settings.fareRange,
        fuelPrices: settings.fuelPrices,
        profile,
    })
}

// ---------------------------------------------------------------
// NEW. Called by rideController.updateRideStatus when a ride is completed (step 9).
// Input : { fareRangeMin, fareRangeMax, distanceKm, vehicleType, city (optional) }
// Output: { finalFare, floor, floorApplied }
// It does NOT check "enabled": a ride that already happened must still get its
// fare if the admin switched the vehicle type off in the middle of the trip.
// ---------------------------------------------------------------
const calculateFinalFare = async ({ fareRangeMin, fareRangeMax, distanceKm, vehicleType, city }) => {
    const { settings, fares, profile } = await loadContext(vehicleType, city)

    return computeFinalFare({
        fareRangeMin,
        fareRangeMax,
        distanceKm,
        fares,
        fareRange: settings.fareRange,
        fuelPrices: settings.fuelPrices,
        profile,
    })
}

module.exports = {
    calculateFare,
    calculateFinalFare,
    // The pure functions are exported for the boundary tests (step 8)
    computeFare,
    computeFloor,
    computeFinalFare,
}