// Weather types and climates for the Ledger's daily weather (src/weather.js).
// This file is also the source for the Avrae weather module: after changing it, run
//   node avrae/build-weather-module.mjs
// so Avrae's !weather keeps giving the same results as the Ledger (a test checks this).
//
// Weights are whole numbers; only their ratio matters. Order matters: the Ledger and
// Avrae walk each list in this order, so never reorder or sort them.
// Temperatures are °F monthly normals (Jan..Dec), each based on a real place.

// key: [emoji, label, short phrase for posts]
export const TYPES = {
  clear: ['☀️', 'Clear Skies', 'clear skies'],
  overcast: ['☁️', 'Overcast', 'grey and overcast'],
  drizzle: ['🌦️', 'Drizzle', 'a light, steady drizzle'],
  rain: ['🌧️', 'Rain', 'rain'],
  downpour: ['🌧️', 'Downpour', 'heavy tropical downpours'],
  storm: ['⛈️', 'Storm', 'thunderstorms'],
  tropical_storm: ['🌀', 'Tropical Storm', 'a howling tropical storm'],
  sea_fog: ['🌫️', 'Sea Fog', 'thick fog rolling in off the water'],
  fog: ['🌫️', 'Fog', 'fog'],
  humid: ['🌡️', 'Muggy', 'hot, sticky air'],
  heat: ['🥵', 'Summer Heat', 'punishing heat'],
  gale: ['💨', 'Gale', 'strong, gusting winds'],
  sandstorm: ['🏜️', 'Sandstorm', 'a hot wind full of sand and dust'],
  frost: ['❄️', 'Frost', 'a hard frost'],
  snow: ['🌨️', 'Snow', 'snow'],
  blizzard: ['🌬️', 'Blizzard', 'a blinding blizzard'],
  ice_storm: ['🧊', 'Ice Storm', 'freezing rain glazing everything in ice'],
  blue_lights: ['✨', 'Blue Lights', 'strange blue lights drifting in the sky']
};
// Types that never last into the next 6-hour period on their own.
export const BRIEF = ['blue_lights'];
// Snow and ice keep the day below freezing-ish: high at most 36°F, low at most 30°F.
export const FROZEN = ['snow', 'blizzard', 'ice_storm'];
// Frost keeps the low at most 30°F.
export const FREEZING = ['frost'];
// [high, low] °F shift for each type (high from the afternoon, low from the night).
export const TEMP_SHIFT = {
  clear: [2, -2], overcast: [-2, 2], drizzle: [-3, 0], rain: [-4, 0], downpour: [-5, 0], storm: [-5, -1], tropical_storm: [-6, -2],
  sea_fog: [-3, 1], fog: [-3, 1], humid: [2, 3], heat: [7, 4], gale: [-3, -2], sandstorm: [3, 2], frost: [-2, -6],
  snow: [-4, -2], blizzard: [-8, -6], ice_storm: [-5, -2], blue_lights: [0, 0]
};

// months: season letter for Jan..Dec. keep: % chance a period keeps the previous period's weather.
export const CLIMATES = {
  temperate: {
    label: 'Temperate', basedOn: 'Arkansas', keep: 55, months: 'WWSSSUUUAAAW',
    high: [51, 56, 65, 74, 81, 89, 93, 93, 86, 75, 63, 53], low: [31, 35, 43, 51, 60, 69, 73, 72, 64, 52, 42, 34],
    seasons: {
      W: [['clear', 22], ['overcast', 24], ['rain', 12], ['sea_fog', 8], ['gale', 6], ['frost', 12], ['snow', 9], ['ice_storm', 2], ['storm', 2], ['blue_lights', 1]],
      S: [['clear', 26], ['overcast', 18], ['drizzle', 5], ['rain', 20], ['sea_fog', 8], ['gale', 7], ['storm', 12], ['frost', 3], ['blue_lights', 1]],
      U: [['clear', 30], ['humid', 18], ['heat', 18], ['overcast', 8], ['rain', 6], ['storm', 12], ['sea_fog', 5], ['gale', 2], ['blue_lights', 1]],
      A: [['clear', 30], ['overcast', 20], ['rain', 16], ['sea_fog', 10], ['gale', 9], ['frost', 7], ['storm', 6], ['blue_lights', 1]]
    }
  },
  desert: {
    label: 'Desert', basedOn: 'Egypt', keep: 65, months: 'WWSSSUUUUAAW',
    high: [66, 69, 75, 82, 90, 93, 94, 94, 91, 86, 77, 69], low: [48, 49, 53, 58, 64, 68, 71, 72, 69, 64, 57, 51],
    seasons: {
      W: [['clear', 64], ['overcast', 14], ['fog', 6], ['rain', 4], ['gale', 8], ['sandstorm', 4]],
      S: [['clear', 50], ['overcast', 8], ['gale', 12], ['sandstorm', 18], ['heat', 10], ['fog', 2]],
      U: [['clear', 40], ['heat', 55], ['sandstorm', 4], ['gale', 1]],
      A: [['clear', 60], ['heat', 20], ['overcast', 8], ['gale', 6], ['sandstorm', 5], ['fog', 1]]
    }
  },
  maritime: {
    label: 'Maritime', basedOn: 'Ireland and the Pacific Northwest', keep: 55, months: 'WWSSSUUUAAAW',
    high: [47, 48, 52, 56, 61, 65, 68, 68, 64, 57, 51, 47], low: [37, 37, 38, 41, 45, 50, 53, 53, 50, 45, 40, 37],
    seasons: {
      W: [['overcast', 26], ['rain', 22], ['drizzle', 16], ['sea_fog', 10], ['gale', 12], ['storm', 4], ['clear', 6], ['frost', 2], ['snow', 2]],
      S: [['overcast', 24], ['drizzle', 18], ['rain', 16], ['clear', 20], ['sea_fog', 10], ['gale', 8], ['storm', 4]],
      U: [['clear', 34], ['overcast', 22], ['drizzle', 14], ['sea_fog', 14], ['rain', 10], ['gale', 4], ['storm', 2]],
      A: [['overcast', 24], ['rain', 22], ['drizzle', 14], ['sea_fog', 12], ['gale', 14], ['clear', 10], ['storm', 4]]
    }
  },
  mediterranean: {
    label: 'Mediterranean', basedOn: 'Greece and southern Italy', keep: 60, months: 'WWSSSUUUUAAW',
    high: [56, 57, 61, 68, 77, 86, 91, 91, 84, 74, 65, 58], low: [44, 44, 47, 52, 60, 68, 73, 73, 66, 59, 52, 46],
    seasons: {
      W: [['clear', 28], ['overcast', 24], ['rain', 26], ['storm', 8], ['gale', 10], ['fog', 4]],
      S: [['clear', 50], ['overcast', 20], ['rain', 14], ['gale', 8], ['storm', 4], ['fog', 4]],
      U: [['clear', 58], ['heat', 34], ['gale', 6], ['storm', 2]],
      A: [['clear', 44], ['overcast', 20], ['rain', 16], ['storm', 8], ['gale', 8], ['heat', 4]]
    }
  },
  tropical: {
    label: 'Tropical', basedOn: 'Southeast Asia', keep: 50, months: 'DDDDWWWWWWDD',
    high: [90, 91, 92, 93, 92, 91, 90, 90, 90, 89, 89, 89], low: [75, 76, 77, 78, 78, 78, 77, 77, 76, 76, 75, 75],
    seasons: {
      D: [['clear', 38], ['humid', 30], ['heat', 14], ['overcast', 10], ['rain', 6], ['storm', 2]],
      W: [['humid', 18], ['downpour', 26], ['storm', 22], ['rain', 18], ['overcast', 12], ['tropical_storm', 2], ['clear', 2]]
    }
  },
  steppe: {
    label: 'Steppe', basedOn: 'the Great Plains and Mongolia', keep: 50, months: 'WWSSSUUUAAWW',
    high: [30, 36, 48, 61, 71, 80, 84, 81, 71, 58, 42, 32], low: [6, 12, 23, 35, 46, 55, 60, 57, 46, 33, 19, 9],
    seasons: {
      W: [['clear', 30], ['overcast', 20], ['gale', 16], ['snow', 18], ['blizzard', 6], ['frost', 10]],
      S: [['clear', 34], ['gale', 22], ['overcast', 16], ['rain', 10], ['storm', 10], ['snow', 4], ['frost', 4]],
      U: [['clear', 44], ['heat', 22], ['storm', 14], ['gale', 12], ['overcast', 6], ['rain', 2]],
      A: [['clear', 40], ['gale', 18], ['overcast', 18], ['rain', 8], ['frost', 12], ['snow', 4]]
    }
  },
  boreal: {
    label: 'Boreal', basedOn: 'northern Canada and Scandinavia', keep: 55, months: 'WWWSSUUUAAWW',
    high: [16, 21, 32, 45, 59, 68, 72, 68, 57, 42, 28, 19], low: [-4, -1, 10, 25, 37, 47, 52, 49, 40, 29, 15, 2],
    seasons: {
      W: [['snow', 30], ['overcast', 22], ['clear', 20], ['blizzard', 10], ['frost', 14], ['gale', 4]],
      S: [['overcast', 24], ['clear', 22], ['rain', 16], ['snow', 14], ['frost', 12], ['fog', 6], ['gale', 6]],
      U: [['clear', 38], ['overcast', 20], ['rain', 20], ['storm', 12], ['fog', 8], ['gale', 2]],
      A: [['overcast', 26], ['rain', 22], ['clear', 16], ['frost', 14], ['snow', 10], ['fog', 6], ['gale', 6]]
    }
  },
  arctic: {
    label: 'Arctic', basedOn: 'Greenland and the tundra', keep: 60, months: 'WWWWSUUUAWWW',
    high: [0, -2, 4, 18, 33, 44, 50, 47, 37, 23, 11, 3], low: [-16, -18, -13, 3, 22, 33, 39, 37, 27, 10, -4, -12],
    seasons: {
      W: [['clear', 22], ['overcast', 18], ['snow', 22], ['blizzard', 18], ['gale', 12], ['frost', 8]],
      S: [['overcast', 26], ['snow', 26], ['clear', 20], ['blizzard', 8], ['gale', 12], ['fog', 8]],
      U: [['overcast', 30], ['clear', 26], ['fog', 18], ['rain', 12], ['gale', 10], ['snow', 4]],
      A: [['overcast', 28], ['snow', 24], ['gale', 16], ['clear', 14], ['fog', 8], ['blizzard', 10]]
    }
  },
  alpine: {
    label: 'Alpine', basedOn: 'the Swiss Alps', keep: 45, months: 'WWWSSUUUAAWW',
    high: [30, 32, 38, 45, 54, 61, 66, 65, 58, 49, 38, 31], low: [14, 14, 19, 26, 34, 41, 45, 45, 39, 31, 22, 15],
    seasons: {
      W: [['snow', 34], ['clear', 22], ['overcast', 18], ['blizzard', 12], ['gale', 8], ['fog', 6]],
      S: [['overcast', 22], ['snow', 18], ['clear', 20], ['rain', 16], ['fog', 10], ['gale', 8], ['storm', 6]],
      U: [['clear', 34], ['overcast', 18], ['storm', 20], ['rain', 14], ['fog', 10], ['gale', 4]],
      A: [['clear', 30], ['overcast', 22], ['rain', 14], ['snow', 14], ['fog', 10], ['gale', 8], ['frost', 2]]
    }
  }
};
export const CLIMATE_KEYS = Object.keys(CLIMATES);
