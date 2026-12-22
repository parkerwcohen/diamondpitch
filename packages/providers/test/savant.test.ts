import { describe, expect, it } from "vitest";
import { parseCsv, savantCsvToPlateAppearances, savantCsvUrl, sortPlateAppearances } from "../src/index";

const H = "game_date,game_pk,at_bat_number,game_year,batter,pitcher,stand,p_throws,home_team,away_team,inning,inning_topbot,outs_when_up,on_1b,on_2b,on_3b,events,n_thruorder_pitcher,launch_speed,launch_angle,estimated_ba_using_speedangle,estimated_slg_using_speedangle,launch_speed_angle,des";
const row = (o: Record<string, string>) => {
  const d: Record<string, string> = {
    game_date: "2025-05-01", game_pk: "778103", at_bat_number: "1", game_year: "2025", batter: "1", pitcher: "2",
    stand: "L", p_throws: "R", home_team: "NYM", away_team: "ATL", inning: "1", inning_topbot: "Top", outs_when_up: "0",
    on_1b: "", on_2b: "", on_3b: "", events: "", n_thruorder_pitcher: "1", launch_speed: "", launch_angle: "",
    estimated_ba_using_speedangle: "", estimated_slg_using_speedangle: "", launch_speed_angle: "", des: "",
    ...o,
  };
  return H.split(",").map((k) => (d[k]!.includes(",") ? `"${d[k]!.replace(/"/g, '""')}"` : d[k])).join(",");
};

describe("savant csv", () => {
  it("parses quotes, escaped quotes, CRLF and a BOM", () => {
    expect(parseCsv('\ufeffa,b\r\n"x, ""y""",2\r\n')).toEqual([["a", "b"], ['x, "y"', "2"]]);
  });

  it("keeps only PA-ending pitches and normalizes them", () => {
    const csv = [
      H,
      row({ at_bat_number: "2", events: "home_run", launch_speed: "108.1", launch_angle: "27", estimated_ba_using_speedangle: ".9", launch_speed_angle: "6", des: 'Olson homers, "deep"' }),
      row({ at_bat_number: "2" }), // earlier pitch, no event
      row({ at_bat_number: "1", events: "truncated_pa", on_1b: "123", on_3b: "456", outs_when_up: "2" }),
      row({ at_bat_number: "3", events: "strikeout", stand: "" }), // bad row
    ].join("\n");
    const r = savantCsvToPlateAppearances(csv);
    expect(r.pitchRows).toBe(4);
    expect(r.skipped).toBe(1);
    expect(r.pas).toHaveLength(2);
    const [hr, tr] = r.pas;
    expect(hr).toMatchObject({ cls: "HOME_RUN", barrel: true, launchSpeed: 108.1, xba: 0.9, awayTeam: "ATL", bases: 0 });
    expect(tr).toMatchObject({ cls: "VOID", eventCode: "truncated_pa", bases: 5, outs: 2, launchSpeed: null });
    expect(sortPlateAppearances(r.pas).map((p) => p.atBatNumber)).toEqual([1, 2]);
  });

  it("requests regular season only, one season, a date range", () => {
    const u = new URL(savantCsvUrl("2025-04-01", "2025-04-06", 2025));
    expect(u.searchParams.get("hfGT")).toBe("R|");
    expect(u.searchParams.get("hfSea")).toBe("2025|");
    expect(u.searchParams.get("game_date_gt")).toBe("2025-04-01");
    expect(u.searchParams.get("hfAB")).toContain("home_run|");
    expect(u.searchParams.get("hfAB")).toContain("truncated_pa|");
  });
});
