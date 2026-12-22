import { describe, expect, it } from "vitest";
import { parseWeather } from "../src/index";

describe("game weather", () => {
  it("parses temperature, wind speed and direction", () => {
    expect(parseWeather({ condition: "Cloudy", temp: "81", wind: "12 mph, Out To CF" })).toMatchObject({ tempF: 81, windMph: 12, windOut: 1, indoor: false });
    expect(parseWeather({ condition: "Sunny", temp: "60", wind: "7 mph, In From LF" })).toMatchObject({ windOut: -1 });
    expect(parseWeather({ condition: "Clear", temp: "70", wind: "9 mph, R To L" })).toMatchObject({ windOut: 0 });
    expect(parseWeather({ condition: "Clear", temp: "70", wind: "0 mph, Calm" })).toMatchObject({ windMph: 0, windOut: 0 });
  });
  it("flags domes and closed roofs, tolerates missing fields", () => {
    expect(parseWeather({ condition: "Dome", temp: "72", wind: "0 mph, None" })!.indoor).toBe(true);
    expect(parseWeather({ condition: "Roof Closed", temp: "72", wind: "" })!.indoor).toBe(true);
    expect(parseWeather({})).toMatchObject({ tempF: null, windMph: null, windOut: 0, indoor: false });
    expect(parseWeather(undefined)).toBeNull();
  });
});
