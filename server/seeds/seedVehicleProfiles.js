// seeds/seedVehicleProfiles.js
// NEW FILE. Creates the first VehicleProfile documents: one REFERENCE profile
// for each vehicle type. The cost floor (fareService, step 7) uses them to
// work out the fuel cost when only the vehicle type is known.
// Run it by hand, from the server folder:
//     node seeds/seedVehicleProfiles.js
//
// SAFE TO RUN TWICE: a profile that already exists is skipped, and nothing is
// ever overwritten, so edits made later by the admin are kept.
//
// WHERE THE NUMBERS COME FROM:
//   engineCc and fuelType : from your survey sheets (bike 70 cc petrol,
//                           car 660 cc petrol, van 800 cc CNG).
//   kmPerUnit             : SAMPLE. I made these up for testing. [TO CONFIRM]
//                           Your sheets have no mileage, no make and no model.
//   Rickshaw              : SAMPLE. There are no rickshaws in Abbottabad, and the
//                           type is switched OFF in Settings. The profile is kept
//                           so the type works if another city is added.

const config = require('../config/env') // loads .env and checks it (first, like the other files)
const mongoose = require('mongoose')
const connectDB = require('../config/db')
const VehicleProfile = require('../models/VehicleProfile')

// ---------------------------------------------------------------
// The profiles to create.
// kmPerUnit means: petrol = km per litre, cng = km per kg.
// All four are the reference profile of their vehicle type.
// ---------------------------------------------------------------
const profiles = [
    {
        make: 'Generic',
        model: 'Bike 70 cc',
        engineCc: 70,               // from survey sheet 1
        vehicleType: 'bike',
        fuelType: 'petrol',
        kmPerUnit: 40,              // SAMPLE km per litre [TO CONFIRM]
        isReference: true,
        isSample: true,
        notes: 'cc and fuel from survey sheet 1. kmPerUnit is SAMPLE, not measured.',
    },
    {
        make: 'Generic',
        model: 'Car 660 cc',
        engineCc: 660,              // from survey sheet 3
        vehicleType: 'car',
        fuelType: 'petrol',
        kmPerUnit: 15,              // SAMPLE km per litre [TO CONFIRM]
        isReference: true,
        isSample: true,
        notes: 'cc and fuel from survey sheet 3. kmPerUnit is SAMPLE, not measured.',
    },
    {
        make: 'Generic',
        model: 'Van 800 cc',
        engineCc: 800,              // from survey sheets 4 and 5
        vehicleType: 'van',
        fuelType: 'cng',            // sheet 4 says CNG, sheet 5 has no fuel ticked [TO CONFIRM]
        kmPerUnit: 12,              // SAMPLE km per kg of CNG [TO CONFIRM]
        isReference: true,
        isSample: true,
        notes: 'cc from sheets 4 and 5, CNG from sheet 4 (sheet 5 has none ticked). kmPerUnit is SAMPLE.',
    },
    {
        make: 'Generic',
        model: 'Rickshaw 200 cc',
        engineCc: 200,              // SAMPLE, no survey data
        vehicleType: 'rickshaw',
        fuelType: 'cng',            // SAMPLE
        kmPerUnit: 25,              // SAMPLE km per kg of CNG [TO CONFIRM]
        isReference: true,
        isSample: true,
        notes: 'All values SAMPLE. No rickshaws in Abbottabad (disabled in Settings).',
    },
]

// ---------------------------------------------------------------
// The main function
// ---------------------------------------------------------------
const run = async () => {
    // 1) Connect to MongoDB (connectDB stops the program if it cannot connect)
    await connectDB()

    // 2) Wait until MongoDB has built the indexes of the model, so the
    //    "only one reference per vehicle type" rule really exists before we insert.
    await VehicleProfile.init()

    let created = 0
    let skipped = 0

    // 3) Go through the list one by one (a normal loop is easy to read)
    for (const profile of profiles) {
        // 3a) Is this exact vehicle already in the list?
        //     The same four fields as the unique index in VehicleProfile.js.
        const sameVehicle = await VehicleProfile.findOne({
            make: profile.make,
            model: profile.model,
            engineCc: profile.engineCc,
            fuelType: profile.fuelType,
        })
        if (sameVehicle) {
            console.log(`Skipped (already exists): ${profile.make} ${profile.model}`)
            skipped += 1
            continue
        }

        // 3b) Does this vehicle type already have an active reference profile?
        //     (For example the admin made a different one.) We never replace it.
        const hasReference = await VehicleProfile.findOne({
            vehicleType: profile.vehicleType,
            isReference: true,
            isActive: true,
        })
        if (hasReference) {
            console.log(`Skipped (${profile.vehicleType} already has a reference profile): ${profile.make} ${profile.model}`)
            skipped += 1
            continue
        }

        // 3c) Create it. create() runs every rule in VehicleProfile.js.
        await VehicleProfile.create(profile)
        console.log(`Created: ${profile.make} ${profile.model} (${profile.vehicleType}, ${profile.fuelType})`)
        created += 1
    }

    console.log(`Done (${config.NODE_ENV}): ${created} created, ${skipped} skipped.`)
    console.log('All kmPerUnit values are SAMPLE [TO CONFIRM]. Replace them with real values later.')
}

// Run it, then always close the database connection and stop
run()
    .catch((err) => {
        console.error('seedVehicleProfiles failed:', err.message)
        process.exitCode = 1
    })
    .finally(async () => {
        await mongoose.disconnect()
    })