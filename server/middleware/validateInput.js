const { body, validationResult } = require('express-validator')

const validate = (req, res, next) => {
    const errors = validationResult(req)
    if (!errors.isEmpty()) {
        return res.status(400).json({ errors: errors.array() })
    }
    next()
}

const signupValidation = [
    body('name').trim().notEmpty().withMessage('Name is required'),
    body('phone').matches(/^03\d{9}$/).withMessage('Enter a valid Pakistani phone number'),
    body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
    validate
]

const loginValidation = [
    body('phone').matches(/^03\d{9}$/).withMessage('Enter a valid phone number'),
    body('password').notEmpty().withMessage('Password is required'),
    validate
]

// NEW: rules for POST /api/driver/location
// Body must be: { "coordinates": [longitude, latitude] }
// Example:      { "coordinates": [73.2215, 34.1688] }
// "custom" lets us write the rule ourselves. We insist on real NUMBERS
// (not text like "73.2") in the right range.
const locationValidation = [
    body('coordinates').custom((coords) => {
        if (!Array.isArray(coords) || coords.length !== 2) {
            throw new Error('coordinates must be [longitude, latitude]')
        }
        const [lng, lat] = coords
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
            throw new Error('coordinates must be two numbers')
        }
        if (lng < -180 || lng > 180 || lat < -90 || lat > 90) {
            throw new Error('coordinates are out of range')
        }
        return true // true means "this value is fine"
    }),
    validate
]

// =====================================================================
// NEW (Option F): rules for PUT /api/admin/settings
//
// The admin sends ONLY the settings that change (a "partial update"):
//   { "fuelPrices": { "petrolPerLitre": 320 } }
//   { "vehicles": { "car": { "perKm": 42 } }, "cancellation": { "fee": 100 } }
//
// Two layers:
//   1) settingsShapeCheck : is the body made only of settings we allow?
//      Anything else (an unknown name, a typo, "updatedBy") gets a 400.
//   2) the field rules    : is each value a real number in a sensible range?
//
// The limits below are SANITY limits for typing mistakes (for example 31000
// instead of 310 for petrol). They are stricter than the model in Settings.js.
// [TO CONFIRM] values.
// =====================================================================

// The vehicle types, the same list as everywhere else
const SETTINGS_VEHICLE_TYPES = ['bike', 'rickshaw', 'car', 'van']

// The fields the admin may change, and the shape they sit in.
// An ARRAY means "these are the allowed field names at this level".
const VEHICLE_FIELDS = ['enabled', 'baseFare', 'perKm', 'perMin', 'minFare', 'maintenancePerKm', 'fixedAllowance']

const SETTINGS_SHAPE = {
    fuelPrices: ['petrolPerLitre', 'cngPerKg', 'electricityPerKwh', 'pricesDate'],
    fareRange: ['lowerFactor', 'upperFactor', 'roundTo'],
    dispatch: ['offerBatchSize', 'offerTimeoutSec', 'driverStaleSec', 'matchRadiusKm'],
    cancellation: ['graceSec', 'fee'],
    vehicles: {
        bike: VEHICLE_FIELDS,
        rickshaw: VEHICLE_FIELDS,
        car: VEHICLE_FIELDS,
        van: VEHICLE_FIELDS,
    },
}

// Helper: is this a normal object like { a: 1 }? (not null, not an array)
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

// ---------------------------------------------------------------
// Helper: walk through the body and collect every problem with its SHAPE.
//   value : the part of the body we are looking at
//   shape : the allowed part of SETTINGS_SHAPE
//   path  : the name so far, for example "vehicles.car"
//   found : { problems: [...], leaves: number of settings found }
// ---------------------------------------------------------------
const walkShape = (value, shape, path, found) => {
    if (!isPlainObject(value)) {
        found.problems.push(`${path} must be an object`)
        return
    }

    for (const key of Object.keys(value)) {
        const here = path === '' ? key : `${path}.${key}`

        if (Array.isArray(shape)) {
            // Last level: "key" must be one of the allowed field names
            if (shape.includes(key)) {
                found.leaves += 1
            } else {
                found.problems.push(`${here} is not a setting you can change`)
            }
        } else if (Object.prototype.hasOwnProperty.call(shape, key)) {
            // A group like "fuelPrices": look one level deeper
            walkShape(value[key], shape[key], here, found)
        } else {
            found.problems.push(`${here} is not a setting you can change`)
        }
    }
}

// ---------------------------------------------------------------
// Layer 1: the shape check. It runs BEFORE the field rules.
// ---------------------------------------------------------------
const settingsShapeCheck = (req, res, next) => {
    const found = { problems: [], leaves: 0 }

    if (!isPlainObject(req.body)) {
        return res.status(400).json({ errors: [{ msg: 'Send a JSON object with the settings to change' }] })
    }

    walkShape(req.body, SETTINGS_SHAPE, '', found)

    if (found.problems.length === 0 && found.leaves === 0) {
        found.problems.push('Send at least one setting to change')
    }

    if (found.problems.length > 0) {
        return res.status(400).json({ errors: found.problems.map((msg) => ({ msg })) })
    }
    next()
}

// ---------------------------------------------------------------
// Helper: make the rule for ONE number field.
//   path    : where it sits in the body, for example 'fuelPrices.petrolPerLitre'
//   min,max : the allowed range
//   integer : true = a whole number only (money that riders pay)
// "optional()" means: if the field is not sent, skip it (a partial update).
// We insist on a real JSON number, so the text "310" is refused.
// ---------------------------------------------------------------
const numberRule = (path, { min, max, integer = false }) =>
    body(path).optional().custom((value) => {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            throw new Error(`${path} must be a number`)
        }
        if (integer && !Number.isInteger(value)) {
            throw new Error(`${path} must be a whole number`)
        }
        if (value < min || value > max) {
            throw new Error(`${path} must be from ${min} to ${max}`)
        }
        return true
    })

// Helper: a field that must be exactly true or false (not the text "true")
const booleanRule = (path) =>
    body(path).optional().custom((value) => {
        if (typeof value !== 'boolean') {
            throw new Error(`${path} must be true or false`)
        }
        return true
    })

// The limits of each vehicle field (the same for all four vehicle types)
const VEHICLE_RULES = {
    baseFare: { min: 0, max: 10000, integer: true },
    perKm: { min: 0, max: 1000 },
    perMin: { min: 0, max: 1000 },
    minFare: { min: 0, max: 10000, integer: true },
    maintenancePerKm: { min: 0, max: 1000 },
    fixedAllowance: { min: 0, max: 10000, integer: true },
}

// ---------------------------------------------------------------
// Layer 2: the field rules, built from the tables above
// ---------------------------------------------------------------
const settingsFieldRules = [
    // Fuel prices (decimals allowed, because fuel prices have them)
    numberRule('fuelPrices.petrolPerLitre', { min: 0.01, max: 10000 }),
    numberRule('fuelPrices.cngPerKg', { min: 0.01, max: 10000 }),
    numberRule('fuelPrices.electricityPerKwh', { min: 0.01, max: 10000 }),

    // The date the fuel prices are valid for: a real date, not in the future
    body('fuelPrices.pricesDate').optional().custom((value) => {
        if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
            throw new Error('fuelPrices.pricesDate must be a date like 2026-12-01')
        }
        const time = Date.parse(value)
        const oneDayMs = 24 * 60 * 60 * 1000
        if (time > Date.now() + oneDayMs) {
            throw new Error('fuelPrices.pricesDate cannot be in the future')
        }
        if (time < Date.parse('2020-01-01')) {
            throw new Error('fuelPrices.pricesDate is too old')
        }
        return true
    }),

    // The shown range
    numberRule('fareRange.lowerFactor', { min: 0.1, max: 1 }),
    numberRule('fareRange.upperFactor', { min: 1, max: 3 }),
    numberRule('fareRange.roundTo', { min: 1, max: 100, integer: true }),

    // Dispatch values (moved from matchingService)
    numberRule('dispatch.offerBatchSize', { min: 1, max: 10, integer: true }),
    numberRule('dispatch.offerTimeoutSec', { min: 5, max: 120, integer: true }),
    numberRule('dispatch.driverStaleSec', { min: 30, max: 3600, integer: true }),
    numberRule('dispatch.matchRadiusKm', { min: 0.5, max: 50 }),

    // Cancellation values (moved from rideController)
    numberRule('cancellation.graceSec', { min: 0, max: 3600, integer: true }),
    numberRule('cancellation.fee', { min: 0, max: 5000, integer: true }),

    // The fare values of each vehicle type: the same rules for all four,
    // so we build them with a loop instead of writing 28 lines by hand
    ...SETTINGS_VEHICLE_TYPES.flatMap((type) => [
        booleanRule(`vehicles.${type}.enabled`),
        ...Object.keys(VEHICLE_RULES).map((field) =>
            numberRule(`vehicles.${type}.${field}`, VEHICLE_RULES[field])
        ),
    ]),
]

// The rules the route will use: shape check, then the field rules, then "validate"
// (validate sends the 400 if any field rule failed)
const settingsUpdateValidation = [settingsShapeCheck, ...settingsFieldRules, validate]

module.exports = { signupValidation, loginValidation, locationValidation, settingsUpdateValidation } // NEW: settingsUpdateValidation added