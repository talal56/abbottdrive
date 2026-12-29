// tests/fareService.test.js
// NEW FILE. Boundary tests for the fare and the operating-cost floor.
// Run them from the server folder with:   npm test
//
// These tests need NO database, NO server and NO internet:
//   - the PURE functions (computeFare, computeFloor, computeFinalFare) get
//     their numbers from the fixtures below
//   - the ASYNC functions are tested with a "mock", which means we replace
//     settingsService with a fake one for the length of one test
//
// The fixtures use the SAME numbers as the seeds (seedSettings.js and
// seedVehicleProfiles.js). They are SAMPLE values, so a change in the seed does
// not change these tests, and these tests do not prove the numbers are right
// for Abbottabad. They prove the RULES work.
//
// "boundary test" = a test placed exactly at the edge of a rule, where bugs hide.
// Analogy: testing a door lock by trying the key, a wrong key, and a key that
// is almost right.

const { describe, test, mock, afterEach } = require('node:test')
const assert = require('node:assert/strict')

const fareService = require('../services/fareService')
const settingsService = require('../services/settingsService')

const { computeFare, computeFloor, computeFinalFare, calculateFare, calculateFinalFare } = fareService

// ---------------------------------------------------------------
// FIXTURES: the numbers the tests use
// ---------------------------------------------------------------

// Fare values of a car. "overrides" changes only the fields a test needs.
// Example: carFares({ minFare: 300 }) is the car with a minimum fare of 300.
const carFares = (overrides = {}) => ({
    enabled: true,
    baseFare: 80,
    perKm: 40,
    perMin: 2,
    minFare: 200,
    maintenancePerKm: 5,
    fixedAllowance: 20,
    ...overrides,
})

const rickshawFares = {
    enabled: false, // switched off, like in Abbottabad
    baseFare: 50,
    perKm: 25,
    perMin: 1.5,
    minFare: 120,
    maintenancePerKm: 3,
    fixedAllowance: 15,
}

const fareRange = { lowerFactor: 0.9, upperFactor: 1.1, roundTo: 10 }
const fuelPrices = { petrolPerLitre: 310, cngPerKg: 308.76, electricityPerKwh: 47.2 }

const carProfile = { fuelType: 'petrol', kmPerUnit: 15 }
const rickshawProfile = { fuelType: 'cng', kmPerUnit: 25 }

// A shortcut: the standard inputs of computeFare, with the changes a test wants
const fareInput = (distanceKm, durationMin, fares = carFares(), profile = carProfile) => ({
    distanceKm, durationMin, fares, fareRange, fuelPrices, profile,
})

// A shortcut: the standard inputs of computeFinalFare
const finalInput = (fareRangeMin, fareRangeMax, distanceKm, fares = carFares(), profile = carProfile) => ({
    fareRangeMin, fareRangeMax, distanceKm, fares, fareRange, fuelPrices, profile,
})

// A shortcut: "is this error the one with this code?" (used by assert.throws)
const hasCode = (code) => (err) => err.code === code

// ---------------------------------------------------------------
// 1) The cost floor
// ---------------------------------------------------------------
describe('computeFloor', () => {
    test('uses the running cost when it is above the minimum fare, rounded up', () => {
        // fuel = 10 / 15 x 310 = 206.67, running = 206.67 + 10 x 5 + 20 = 276.67
        const { floor, fuelCost } = computeFloor({
            distanceKm: 10, fares: carFares(), fuelPrices, profile: carProfile, roundTo: 10,
        })
        assert.ok(Math.abs(fuelCost - 206.6667) < 0.001)
        assert.equal(floor, 280)
    })

    test('uses the minimum fare when the running cost is lower', () => {
        // 1 km costs about 45.67 to run, but the minimum fare is 200
        const { floor } = computeFloor({
            distanceKm: 1, fares: carFares(), fuelPrices, profile: carProfile, roundTo: 10,
        })
        assert.equal(floor, 200)
    })

    test('rounds UP to the next step, never to the nearest', () => {
        // running = 206.67 + 50 + 15 = 271.67. The nearest step is 270, the step up is 280.
        // 270 would be BELOW the real cost, so the floor must be 280.
        const { floor } = computeFloor({
            distanceKm: 10, fares: carFares({ minFare: 0, fixedAllowance: 15 }),
            fuelPrices, profile: carProfile, roundTo: 10,
        })
        assert.equal(floor, 280)
    })

    test('uses the right fuel price for each fuel type', () => {
        // kmPerUnit 1 and 10 km: the fuel cost is simply 10 x the price.
        // running = fuel + 10 x 5 + 20 = fuel + 70. Minimum fare is 0, so it does not interfere.
        const fares = carFares({ minFare: 0 })
        const floorFor = (fuelType) => computeFloor({
            distanceKm: 10, fares, fuelPrices, profile: { fuelType, kmPerUnit: 1 }, roundTo: 10,
        }).floor

        assert.equal(floorFor('petrol'), 3170)  // 3100 + 70
        assert.equal(floorFor('hybrid'), 3170)  // a hybrid uses the PETROL price
        assert.equal(floorFor('cng'), 3160)     // 3087.6 + 70 = 3157.6, up to 3160
        assert.equal(floorFor('ev'), 550)       // 472 + 70 = 542, up to 550
    })

    test('refuses an unknown fuel type', () => {
        assert.throws(
            () => computeFloor({
                distanceKm: 10, fares: carFares(), fuelPrices,
                profile: { fuelType: 'diesel', kmPerUnit: 10 }, roundTo: 10,
            }),
            hasCode('FARE_BAD_INPUT')
        )
    })

    test('refuses a kmPerUnit of 0 and a distance of 0', () => {
        // kmPerUnit 0 would divide by zero
        assert.throws(
            () => computeFloor({
                distanceKm: 10, fares: carFares(), fuelPrices,
                profile: { fuelType: 'petrol', kmPerUnit: 0 }, roundTo: 10,
            }),
            hasCode('FARE_BAD_INPUT')
        )
        assert.throws(
            () => computeFloor({
                distanceKm: 0, fares: carFares(), fuelPrices, profile: carProfile, roundTo: 10,
            }),
            hasCode('FARE_BAD_INPUT')
        )
    })
})

// ---------------------------------------------------------------
// 2) The fare range (these are the four boundary tests of the architecture guide)
// ---------------------------------------------------------------
describe('computeFare', () => {
    test('a range ABOVE the floor is unchanged', () => {
        // rule fare = 80 + 10 x 40 + 20 x 2 = 520, raw range 470 to 570, floor 280
        assert.deepEqual(computeFare(fareInput(10, 20)), {
            min: 470, max: 570, median: 520, floor: 280, floorApplied: false, fareSource: 'rules',
        })
    })

    test('a range ENTIRELY below the floor is rebuilt above it', () => {
        // 1 km, 3 min: rule fare = 126, raw range 110 to 140, floor 200
        // Both ends are below 200, so the whole range becomes 200.
        assert.deepEqual(computeFare(fareInput(1, 3)), {
            min: 200, max: 200, median: 200, floor: 200, floorApplied: true, fareSource: 'rules',
        })
    })

    test('a range PARTLY below the floor has its minimum raised to the floor', () => {
        // 5 km, 10 min: rule fare = 300, raw range 270 to 330. The floor is 300 (minimum fare).
        const result = computeFare(fareInput(5, 10, carFares({ minFare: 300 })))
        assert.equal(result.min, 300)
        assert.equal(result.max, 330)
        assert.equal(result.floorApplied, true)
    })

    test('a minimum EXACTLY at the floor is not counted as raised', () => {
        // raw minimum is 270 and the floor is 270: nothing had to be raised
        const result = computeFare(fareInput(5, 10, carFares({ minFare: 270 })))
        assert.equal(result.min, 270)
        assert.equal(result.floor, 270)
        assert.equal(result.floorApplied, false)
    })

    test('for many trips: min is never below the floor, max never below min, all whole steps', () => {
        const vehicles = [
            [carFares(), carProfile],
            [rickshawFares, rickshawProfile],
            [carFares({ maintenancePerKm: 20 }), { fuelType: 'petrol', kmPerUnit: 3 }], // a thirsty vehicle
        ]
        const distances = [0.5, 1, 2.5, 4, 7, 10.7, 25]
        const durations = [1, 5, 12, 30]

        for (const [fares, profile] of vehicles) {
            for (const distanceKm of distances) {
                for (const durationMin of durations) {
                    const r = computeFare(fareInput(distanceKm, durationMin, fares, profile))
                    const label = `${distanceKm} km, ${durationMin} min`

                    assert.ok(r.min >= r.floor, `min below floor for ${label}`)
                    assert.ok(r.max >= r.min, `max below min for ${label}`)
                    assert.ok(r.median >= r.min && r.median <= r.max, `median outside range for ${label}`)
                    // whole rupees, in steps of 10
                    for (const value of [r.min, r.max, r.median, r.floor]) {
                        assert.ok(Number.isInteger(value) && value % 10 === 0, `${value} is not a whole step for ${label}`)
                    }
                }
            }
        }
    })

    test('refuses a distance or a duration that is not greater than 0', () => {
        assert.throws(() => computeFare(fareInput(0, 10)), hasCode('FARE_BAD_INPUT'))
        assert.throws(() => computeFare(fareInput(5, -1)), hasCode('FARE_BAD_INPUT'))
    })
})

// ---------------------------------------------------------------
// 3) The real final fare at completion
// ---------------------------------------------------------------
describe('computeFinalFare', () => {
    test('is the median of the stored range when it is above the floor', () => {
        // range 470 to 570, median 520, floor 280
        assert.deepEqual(computeFinalFare(finalInput(470, 570, 10)), {
            finalFare: 520, floor: 280, floorApplied: false,
        })
    })

    test('is raised to the floor when the median is below it', () => {
        // range 100 to 140, median 120, floor 280
        assert.deepEqual(computeFinalFare(finalInput(100, 140, 10)), {
            finalFare: 280, floor: 280, floorApplied: true,
        })
    })

    test('a median exactly at the floor is not counted as raised', () => {
        // range 270 to 290, median 280, floor 280
        assert.deepEqual(computeFinalFare(finalInput(270, 290, 10)), {
            finalFare: 280, floor: 280, floorApplied: false,
        })
    })

    test('an odd middle value stays inside the stored range', () => {
        // the exact middle of 440 and 450 is 445, which rounds to 450 (not above the maximum)
        const result = computeFinalFare(finalInput(440, 450, 10))
        assert.ok(result.finalFare >= 440 && result.finalFare <= 450)
    })

    test('refuses a stored range that is not valid', () => {
        assert.throws(() => computeFinalFare(finalInput(500, 400, 10)), hasCode('FARE_BAD_INPUT'))  // max below min
        assert.throws(() => computeFinalFare(finalInput(0, 400, 10)), hasCode('FARE_BAD_INPUT'))    // min is 0
        assert.throws(() => computeFinalFare(finalInput(NaN, 400, 10)), hasCode('FARE_BAD_INPUT'))  // not a number
    })
})

// ---------------------------------------------------------------
// 4) The async functions, with a FAKE settingsService (a "mock")
// The fake returns the fixtures above instead of reading MongoDB.
// afterEach puts the real functions back after every test.
// ---------------------------------------------------------------
describe('calculateFare and calculateFinalFare (Settings mocked)', () => {
    const fakeSettings = {
        city: 'Abbottabad',
        vehicles: { car: carFares(), rickshaw: rickshawFares },
        fareRange,
        fuelPrices,
    }
    const fakeProfiles = { car: carProfile, rickshaw: rickshawProfile }

    // Replace the two settingsService functions that fareService calls
    const useFakeSettings = () => {
        mock.method(settingsService, 'getSettings', async () => fakeSettings)
        mock.method(settingsService, 'getReferenceProfile', async (type) => fakeProfiles[type])
    }

    afterEach(() => {
        mock.restoreAll()
    })

    test('calculateFare returns the range of an enabled vehicle type', async () => {
        useFakeSettings()
        const result = await calculateFare({ distanceKm: 10, durationMin: 20, vehicleType: 'car' })
        assert.equal(result.min, 470)
        assert.equal(result.max, 570)
        assert.equal(result.floor, 280)
        assert.equal(result.fareSource, 'rules')
    })

    test('calculateFare refuses a vehicle type that is switched off', async () => {
        useFakeSettings()
        await assert.rejects(
            calculateFare({ distanceKm: 5, durationMin: 10, vehicleType: 'rickshaw' }),
            hasCode('VEHICLE_DISABLED')
        )
    })

    test('calculateFare refuses a vehicle type that does not exist', async () => {
        useFakeSettings()
        await assert.rejects(
            calculateFare({ distanceKm: 5, durationMin: 10, vehicleType: 'tractor' }),
            hasCode('VEHICLE_UNKNOWN')
        )
    })

    test('calculateFinalFare still works when the vehicle type was switched off mid-trip', async () => {
        useFakeSettings()
        // range 200 to 240, median 220, rickshaw floor 120
        const result = await calculateFinalFare({
            fareRangeMin: 200, fareRangeMax: 240, distanceKm: 5, vehicleType: 'rickshaw',
        })
        assert.deepEqual(result, { finalFare: 220, floor: 120, floorApplied: false })
    })
})