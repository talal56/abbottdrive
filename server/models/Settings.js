// models/Settings.js
// NEW FILE. Stores all the numbers the admin may change, one document per city.
// Abbottabad is the first city. Nothing in fareService, rideController or
// matchingService should be hardcoded any more: they read these values
// through services/settingsService.js (step 6).
//
// Analogy: this is the "price board" of the city. The code is the cashier.
// The cashier never remembers prices, they always read the board.
//
// IMPORTANT: this file has NO default values on purpose. A default would be a
// hidden hardcoded number. The first values come from seeds/seedSettings.js
// (step 4), where every SAMPLE value is clearly marked [TO CONFIRM].

const mongoose = require('mongoose')

// ---------------------------------------------------------------
// Helper rule: a value must be a whole number.
// Money that riders pay (base fare, minimum fare, fees) is stored as whole
// rupees, never as decimals (see the architecture guide, section 11).
// ---------------------------------------------------------------
const wholeNumber = {
    validator: Number.isInteger,
    message: '{PATH} must be a whole number',
}

// ---------------------------------------------------------------
// The fare values of ONE vehicle type (bike, rickshaw, car or van).
// "_id: false" stops Mongoose adding a pointless id to each one.
// ---------------------------------------------------------------
const vehicleFareSchema = new mongoose.Schema({
    // false = this vehicle type cannot be requested in this city.
    // Example: there are no rickshaws in Abbottabad, so rickshaw is false.
    // The rates stay saved, so the type can be switched on again later.
    enabled: { type: Boolean, required: true },

    // Fixed charge for starting any trip (whole rupees)
    baseFare: { type: Number, required: true, min: 0, validate: wholeNumber },

    // Charge for every kilometre (rupees, decimals allowed, for example 12.5)
    perKm: { type: Number, required: true, min: 0 },

    // Charge for every minute of travel (rupees, decimals allowed, for example 1.5)
    perMin: { type: Number, required: true, min: 0 },

    // The lowest fare we will ever show for this type (whole rupees)
    minFare: { type: Number, required: true, min: 0, validate: wholeNumber },

    // Part of the operating-cost floor: wear and tear per kilometre (rupees)
    maintenancePerKm: { type: Number, required: true, min: 0 },

    // Part of the operating-cost floor: a small fixed amount per trip (whole rupees)
    fixedAllowance: { type: Number, required: true, min: 0, validate: wholeNumber },
}, { _id: false })

// ---------------------------------------------------------------
// The settings of one city
// ---------------------------------------------------------------
const settingsSchema = new mongoose.Schema({
    // The city name, for example 'Abbottabad'.
    // "unique" means one Settings document per city (it also creates an index).
    city: { type: String, required: true, unique: true, trim: true },

    // Fare values per vehicle type. The four names match the vehicle types
    // used everywhere else (Ride.js, Vehicle.js): bike, rickshaw, car, van.
    vehicles: {
        bike: { type: vehicleFareSchema, required: true },
        rickshaw: { type: vehicleFareSchema, required: true },
        car: { type: vehicleFareSchema, required: true },
        van: { type: vehicleFareSchema, required: true },
    },

    // Fuel prices. Decimals are allowed here, because fuel prices have them.
    // The admin changes these by hand when the prices change.
    // A hybrid vehicle uses the petrol price (decision for this task).
    fuelPrices: {
        petrolPerLitre: { type: Number, required: true, min: 0.01 },      // PKR per litre
        cngPerKg: { type: Number, required: true, min: 0.01 },            // PKR per kg
        electricityPerKwh: { type: Number, required: true, min: 0.01 },   // PKR per kWh
        // The date these prices are valid for. It helps the admin see when
        // the prices are old (the survey notes say to record the price date).
        pricesDate: { type: Date, required: true },
    },

    // The shown range is "calculated fare x lowerFactor" to "calculated fare x upperFactor"
    fareRange: {
        lowerFactor: { type: Number, required: true, min: 0.1, max: 1 },   // for example 0.9 = 10% below
        upperFactor: { type: Number, required: true, min: 1, max: 3 },     // for example 1.1 = 10% above
        // Every fare is rounded to this many rupees (for example 10)
        roundTo: { type: Number, required: true, min: 1, max: 100, validate: wholeNumber },
    },

    // Values moved here from matchingService.js (Option B).
    // Times are stored in SECONDS and distances in KILOMETRES.
    dispatch: {
        // How many drivers get the ride request at the same time
        offerBatchSize: { type: Number, required: true, min: 1, max: 10, validate: wholeNumber },
        // Seconds a driver has to answer (the countdown)
        offerTimeoutSec: { type: Number, required: true, min: 5, max: 120, validate: wholeNumber },
        // A driver not heard from for this many seconds is skipped (weak signal)
        driverStaleSec: { type: Number, required: true, min: 30, max: 3600, validate: wholeNumber },
        // Only drivers within this many kilometres of the pickup are offered the ride
        matchRadiusKm: { type: Number, required: true, min: 0.5, max: 50 },
    },

    // Values moved here from rideController.js (Option B)
    cancellation: {
        // Free cancellation for this many seconds after a driver accepts
        graceSec: { type: Number, required: true, min: 0, max: 3600, validate: wholeNumber },
        // The fee (whole rupees) the rider pays when cancelling after the grace time
        fee: { type: Number, required: true, min: 0, validate: wholeNumber },
    },

    // Which admin saved the last change (filled by the admin API in step 11)
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true }) // createdAt and updatedAt are added by Mongoose

// ---------------------------------------------------------------
// A rule that involves TWO fields, so a single "min" or "max" cannot check it:
// the lower factor must never be bigger than the upper factor.
// (The min/max rules above already keep lowerFactor at 1 or less and
// upperFactor at 1 or more, so this is a second safety net.)
// "invalidate" marks the field as wrong and the save is refused.
// NOTE: this runs on save() and create(). It does NOT run on findOneAndUpdate,
// so the admin API (step 11) must load the document, change it, and call save().
// ---------------------------------------------------------------
settingsSchema.pre('validate', function () {
    if (this.fareRange &&
        typeof this.fareRange.lowerFactor === 'number' &&
        typeof this.fareRange.upperFactor === 'number' &&
        this.fareRange.lowerFactor > this.fareRange.upperFactor) {
        this.invalidate('fareRange.lowerFactor', 'lowerFactor must not be bigger than upperFactor')
    }
})

module.exports = mongoose.model('Settings', settingsSchema)