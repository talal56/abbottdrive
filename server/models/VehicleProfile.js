// models/VehicleProfile.js
// NEW FILE. A reference list of vehicle models with their fuel efficiency.
// The cost floor (fareService, step 7) reads it to work out the fuel cost:
//     fuel cost = distance km / kmPerUnit x fuel price
//
// Analogy: this is the "fuel-use table" in a workshop. The mechanic looks up
// the vehicle in the table, and never trusts what a driver says about mileage.
//
// Why a reference list and not a number typed by the driver?
// A driver could type a better mileage to raise the fare. Only the admin
// edits this list (the admin API comes in task G).
//
// DECISION FOR THIS TASK: Vehicle.js is NOT linked to this model yet (task G).
// For now the cost floor uses the REFERENCE profile of each vehicle type:
// the one profile marked isReference: true.

const mongoose = require('mongoose')

// The same lists used by Vehicle.js and Ride.js
const VEHICLE_TYPES = ['bike', 'rickshaw', 'car', 'van']
const FUEL_TYPES = ['petrol', 'cng', 'hybrid', 'ev']

const vehicleProfileSchema = new mongoose.Schema({
    // The company, for example 'Suzuki'. A generic profile may use 'Generic'.
    make: { type: String, required: true, trim: true, maxlength: 50 },

    // The model name, for example 'Alto'. A generic profile may use 'Car 660 cc'.
    model: { type: String, required: true, trim: true, maxlength: 50 },

    // Engine size in cc, for example 660.
    // Required for every fuel type EXCEPT electric (an electric motor has no cc).
    engineCc: {
        type: Number,
        min: 1,
        max: 10000,
        required: function () {
            return this.fuelType !== 'ev'
        },
    },

    // bike, rickshaw, car or van
    vehicleType: { type: String, enum: VEHICLE_TYPES, required: true },

    // petrol, cng, hybrid or ev
    fuelType: { type: String, enum: FUEL_TYPES, required: true },

    // How far the vehicle goes with ONE unit of fuel:
    //   petrol and hybrid : km per LITRE
    //   cng               : km per KILOGRAM
    //   ev                : km per kWh
    // It must be greater than 0, because the floor divides by it.
    kmPerUnit: { type: Number, required: true, min: 0.1, max: 500 },

    // true = this is the profile the estimate uses for its vehicle type,
    // when no real vehicle is known yet. Only ONE active reference profile
    // per vehicle type is allowed (see the index below).
    isReference: { type: Boolean, default: false },

    // false = hidden from use (the admin can retire a profile without deleting it)
    isActive: { type: Boolean, default: true },

    // true = the numbers are made-up test values, not confirmed.
    // It keeps the "SAMPLE / [TO CONFIRM]" mark inside the database too,
    // so the admin dashboard can show it later.
    isSample: { type: Boolean, default: false },

    // Free text: where the numbers came from (for the thesis), up to 200 characters
    notes: { type: String, trim: true, maxlength: 200 },
}, { timestamps: true })

// ---------------------------------------------------------------
// Index 1: the same vehicle cannot be listed twice.
// The seed (step 5) also uses these four fields to find a profile, so
// running the seed twice never creates duplicates.
// ---------------------------------------------------------------
vehicleProfileSchema.index(
    { make: 1, model: 1, engineCc: 1, fuelType: 1 },
    { unique: true }
)

// ---------------------------------------------------------------
// Index 2: at most ONE active reference profile per vehicle type.
// "partialFilterExpression" means the unique rule applies only to the
// documents that match it. Normal profiles are not affected.
// If an admin tries to mark a second reference for 'car', MongoDB refuses it.
// ---------------------------------------------------------------
vehicleProfileSchema.index(
    { vehicleType: 1 },
    { unique: true, partialFilterExpression: { isReference: true, isActive: true } }
)

// ---------------------------------------------------------------
// A rule that involves TWO fields: a retired profile cannot be the reference.
// (A hidden profile must never give the cost floor its numbers.)
// NOTE: this runs on save() and create(). It does NOT run on findOneAndUpdate
// and updateOne, so the admin API (task G) must load the document, change it,
// and call save().
// ---------------------------------------------------------------
vehicleProfileSchema.pre('validate', function () {
    if (this.isReference && !this.isActive) {
        this.invalidate('isReference', 'A profile that is not active cannot be the reference profile')
    }
})

// ---------------------------------------------------------------
// A small helper that is not saved in the database: the name of the unit
// for kmPerUnit, so messages and the admin screen can say "km per litre".
// Usage: profile.unitLabel
// ---------------------------------------------------------------
vehicleProfileSchema.virtual('unitLabel').get(function () {
    if (this.fuelType === 'cng') return 'km per kg'
    if (this.fuelType === 'ev') return 'km per kWh'
    return 'km per litre' // petrol and hybrid
})

module.exports = mongoose.model('VehicleProfile', vehicleProfileSchema)