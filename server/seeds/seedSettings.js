// seeds/seedSettings.js
// NEW FILE. Creates the FIRST Settings document for Abbottabad.
// Run it by hand, from the server folder:
//     node seeds/seedSettings.js
//
// SAFE TO RUN TWICE: if the Abbottabad settings already exist, it does
// NOTHING. It never overwrites values the admin has changed. (To start
// again from the defaults, delete the document in MongoDB Compass first.)
//
// Every number below is marked:
//   CONFIRMED = you gave it to me
//   SAMPLE    = a made-up test value. [TO CONFIRM] before a real launch.
// The admin replaces the SAMPLE values later through the Settings API (step 11).

const config = require('../config/env') // loads .env and checks it (first, like the other files)
const mongoose = require('mongoose')
const connectDB = require('../config/db')
const Settings = require('../models/Settings')

const CITY = 'Abbottabad'

// ---------------------------------------------------------------
// The default Abbottabad settings.
// ---------------------------------------------------------------
const abbottabadSettings = {
    city: CITY,

    // -------------------------------------------------------------
    // Fare values per vehicle type.
    // baseFare, perKm, perMin and minFare: SAMPLE. They are the same numbers
    //   that fareService.js uses today. [TO CONFIRM] with the survey (task E).
    // maintenancePerKm and fixedAllowance: SAMPLE. I made these up for testing,
    //   they come from nowhere real. [TO CONFIRM]
    // -------------------------------------------------------------
    vehicles: {
        bike: {
            enabled: true,
            baseFare: 30,           // SAMPLE [TO CONFIRM]
            perKm: 15,              // SAMPLE [TO CONFIRM]
            perMin: 1,              // SAMPLE [TO CONFIRM]
            minFare: 80,            // SAMPLE [TO CONFIRM]
            maintenancePerKm: 2,    // SAMPLE [TO CONFIRM]
            fixedAllowance: 10,     // SAMPLE [TO CONFIRM]
        },
        rickshaw: {
            // CONFIRMED: there are no rickshaws in Abbottabad, so this type is
            // switched OFF. The rates stay here, ready for another city.
            enabled: false,
            baseFare: 50,           // SAMPLE [TO CONFIRM]
            perKm: 25,              // SAMPLE [TO CONFIRM]
            perMin: 1.5,            // SAMPLE [TO CONFIRM]
            minFare: 120,           // SAMPLE [TO CONFIRM]
            maintenancePerKm: 3,    // SAMPLE [TO CONFIRM]
            fixedAllowance: 15,     // SAMPLE [TO CONFIRM]
        },
        car: {
            enabled: true,
            baseFare: 80,           // SAMPLE [TO CONFIRM]
            perKm: 40,              // SAMPLE [TO CONFIRM]
            perMin: 2,              // SAMPLE [TO CONFIRM]
            minFare: 200,           // SAMPLE [TO CONFIRM]
            maintenancePerKm: 5,    // SAMPLE [TO CONFIRM]
            fixedAllowance: 20,     // SAMPLE [TO CONFIRM]
        },
        van: {
            enabled: true,
            baseFare: 100,          // SAMPLE [TO CONFIRM]
            perKm: 50,              // SAMPLE [TO CONFIRM]
            perMin: 2.5,            // SAMPLE [TO CONFIRM]
            minFare: 250,           // SAMPLE [TO CONFIRM]
            maintenancePerKm: 6,    // SAMPLE [TO CONFIRM]
            fixedAllowance: 25,     // SAMPLE [TO CONFIRM]
        },
    },

    // -------------------------------------------------------------
    // Fuel prices. You gave me these, dated 01/12/2026 (1 December 2026).
    // The date is written as a UTC date: Date.UTC(year, month, day), and
    // JavaScript counts months from 0, so 11 means December.
    // -------------------------------------------------------------
    fuelPrices: {
        petrolPerLitre: 310,         // CONFIRMED: PKR per litre
        cngPerKg: 308.76,            // CONFIRMED: PKR per kg
        electricityPerKwh: 47.2,     // CHOSEN by you: top slab of the 3.95 to 47.20 range [TO CONFIRM]
        pricesDate: new Date(Date.UTC(2026, 11, 1)),
    },

    // -------------------------------------------------------------
    // The shown range: 10% below to 10% above, rounded to Rs 10.
    // These are the values fareService.js has hardcoded today.
    // -------------------------------------------------------------
    fareRange: {
        lowerFactor: 0.9,   // SAMPLE [TO CONFIRM]
        upperFactor: 1.1,   // SAMPLE [TO CONFIRM]
        roundTo: 10,        // SAMPLE [TO CONFIRM]
    },

    // -------------------------------------------------------------
    // Dispatch values. These are the SAME numbers matchingService.js uses
    // today (Option B), so behaviour does not change when step 10 moves them.
    // All of them are [TO CONFIRM], as in the handoff.
    // -------------------------------------------------------------
    dispatch: {
        offerBatchSize: 3,     // drivers who get the request at once
        offerTimeoutSec: 20,   // countdown in seconds
        driverStaleSec: 180,   // 3 minutes not heard from
        matchRadiusKm: 5,      // kilometres from the pickup
    },

    // -------------------------------------------------------------
    // Cancellation. The SAME numbers rideController.js uses today:
    // 2 minutes free, then Rs 50. [TO CONFIRM]
    // NOTE: the app cannot collect this fee yet (no online payment).
    // See the cancellationFeeStatus plan in step 9 and task G.
    // -------------------------------------------------------------
    cancellation: {
        graceSec: 120,
        fee: 50,
    },
}

// ---------------------------------------------------------------
// The main function
// ---------------------------------------------------------------
const run = async () => {
    // 1) Connect to MongoDB (connectDB stops the program if it cannot connect)
    await connectDB()

    // 2) Do the Abbottabad settings already exist?
    //    If yes, stop here. We never overwrite what the admin may have edited.
    const existing = await Settings.findOne({ city: CITY })
    if (existing) {
        console.log(`Settings for ${CITY} already exist. Nothing to do.`)
        return
    }

    // 3) Create them. create() runs every rule in Settings.js, so a wrong
    //    value above stops the seed with a clear message.
    await Settings.create(abbottabadSettings)

    console.log(`Settings for ${CITY} created (${config.NODE_ENV}).`)
    console.log('Most values are SAMPLE [TO CONFIRM]. Change them later with the admin Settings API.')
}

// Run it, then always close the database connection and stop
run()
    .catch((err) => {
        console.error('seedSettings failed:', err.message)
        process.exitCode = 1
    })
    .finally(async () => {
        await mongoose.disconnect()
    })