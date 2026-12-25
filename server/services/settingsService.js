// services/settingsService.js
// NEW FILE. The ONE place that reads the Settings and the reference
// VehicleProfile from the database. fareService, rideController and
// matchingService call this file. They never talk to the Settings model.
//
// Analogy: the Settings document is the price board on the wall. This file is
// the clerk who reads the board for everybody. The clerk remembers what the
// board said for one minute (the cache), so 100 riders asking for a fare in the
// same minute do not send 100 queries to MongoDB.
//
// Nothing here comes from config/env.js: these functions need no .env values.
// The cache time and the default city are plain constants below.

const Settings = require('../models/Settings')
const VehicleProfile = require('../models/VehicleProfile')

// The city used when the caller does not name one.
// AbbottDrive works in one city for now. env.js is not changed in this task.
const DEFAULT_CITY = 'Abbottabad'

// How long a loaded value is remembered. After this the next request reads
// MongoDB again. So when the admin changes a price, new estimates use it
// within about one minute (the admin API also clears the cache at once).
const CACHE_MS = 60 * 1000

// ---------------------------------------------------------------
// The cache lives in server memory (the same idea as the "offers" Map in
// matchingService). It works for ONE server instance and is lost on restart.
//   cache   : key -> { value, expiresAt }
//   pending : key -> a loading Promise (see "remember" below)
// ---------------------------------------------------------------
const cache = new Map()
const pending = new Map()

// ---------------------------------------------------------------
// Helper: build an error that carries a short machine-readable code.
// Callers can check error.code, for example 'SETTINGS_MISSING'.
// ---------------------------------------------------------------
const makeError = (code, message) => {
    const err = new Error(message)
    err.code = code
    return err
}

// ---------------------------------------------------------------
// Helper: return the remembered value for "key", or load it with "loader".
//   1) a fresh value is in the cache: return it (no database call)
//   2) another request is already loading this key: wait for THAT request,
//      so ten requests at the same moment cause ONE database query
//   3) otherwise: load it, remember it, return it
// If the loader throws (for example "settings missing"), nothing is
// remembered, so the next request tries again.
// ---------------------------------------------------------------
const remember = async (key, loader) => {
    const hit = cache.get(key)
    if (hit && hit.expiresAt > Date.now()) {
        return hit.value
    }

    if (pending.has(key)) {
        return pending.get(key)
    }

    const loading = loader()
        .then((value) => {
            cache.set(key, { value, expiresAt: Date.now() + CACHE_MS })
            return value
        })
        .finally(() => {
            pending.delete(key) // success or failure, this loading is over
        })

    pending.set(key, loading)
    return loading
}

// ---------------------------------------------------------------
// Get the Settings of one city.
// Input : city (text), for example 'Abbottabad'. Optional.
// Output: a plain JavaScript object (not a Mongoose document).
//         DO NOT change it: it is shared by every request until the cache expires.
// Error : code 'SETTINGS_MISSING' if the city has no Settings document.
// ---------------------------------------------------------------
const getSettings = async (city = DEFAULT_CITY) => {
    // The name must be non-empty text, because it becomes part of a database query
    if (typeof city !== 'string' || city.trim() === '') {
        throw makeError('SETTINGS_BAD_CITY', 'city must be a non-empty text')
    }
    const cleanCity = city.trim()

    return remember(`settings:${cleanCity}`, async () => {
        // lean() returns a light plain object, which is faster and cannot be saved by mistake
        const settings = await Settings.findOne({ city: cleanCity }).lean()
        if (!settings) {
            throw makeError(
                'SETTINGS_MISSING',
                `Settings for ${cleanCity} are missing. Run: node seeds/seedSettings.js`
            )
        }
        return settings
    })
}

// ---------------------------------------------------------------
// Get the REFERENCE profile of a vehicle type (the active profile marked
// isReference). The cost floor uses its fuelType and kmPerUnit when the real
// vehicle is not known yet.
// Input : vehicleType: 'bike', 'rickshaw', 'car' or 'van'
// Output: a plain object (do not change it)
// Error : code 'PROFILE_MISSING' if that type has no reference profile.
// ---------------------------------------------------------------
const getReferenceProfile = async (vehicleType) => {
    if (typeof vehicleType !== 'string' || vehicleType.trim() === '') {
        throw makeError('PROFILE_BAD_TYPE', 'vehicleType must be a non-empty text')
    }
    const cleanType = vehicleType.trim()

    return remember(`profile:${cleanType}`, async () => {
        const profile = await VehicleProfile.findOne({
            vehicleType: cleanType,
            isReference: true,
            isActive: true,
        }).lean()
        if (!profile) {
            throw makeError(
                'PROFILE_MISSING',
                `No reference vehicle profile for "${cleanType}". Run: node seeds/seedVehicleProfiles.js`
            )
        }
        return profile
    })
}

// ---------------------------------------------------------------
// Forget everything that was remembered.
// The admin Settings API (step 11) calls this right after a save, so the
// next estimate uses the new values at once, not after a minute.
// Tests also use it to start clean.
// ---------------------------------------------------------------
const clearCache = () => {
    cache.clear()
}

module.exports = { DEFAULT_CITY, getSettings, getReferenceProfile, clearCache }