import { describe, expect, it } from "vitest";
import { initials, usernameProblem, PROFILE_ERRORS, AVATAR_COLORS } from "../lib/profile";
import { friendlyAuthError, validEmail } from "../lib/auth";

describe("client mirrors of server rules", () => {
  it("username rule matches the database check ^[a-z0-9_]{3,20}$", () => {
    for (const ok of ["abc", "chipper_10", "a".repeat(20), "___"]) expect(usernameProblem(ok)).toBeNull();
    for (const bad of ["ab", "a".repeat(21), "Upper", "has space", "dash-y", "émile", ""]) expect(usernameProblem(bad)).not.toBeNull();
  });
  it("every server reason has a friendly message", () => {
    for (const r of ["username_invalid", "username_reserved", "username_taken", "inappropriate", "display_name_invalid",
      "team_unknown", "color_invalid", "visibility_invalid", "rate_limited", "not_authenticated", "account_deleted"]) {
      expect(PROFILE_ERRORS[r]).toBeTruthy();
    }
  });
  it("avatar colors match the database check", () => {
    expect(Object.keys(AVATAR_COLORS).sort()).toEqual(["blue", "gold", "gray", "green", "navy", "orange", "purple", "red"]);
  });
  it("initials", () => {
    expect(initials("Chipper Jones")).toBe("CJ");
    expect(initials("ronald acuña jr")).toBe("RJ");
    expect(initials("Fan")).toBe("FA");
    expect(initials("  ")).toBe("?");
  });
  it("email and auth errors", () => {
    expect(validEmail("a@b.co")).toBe(true);
    expect(validEmail("a@b")).toBe(false);
    expect(validEmail("no at.com")).toBe(false);
    expect(friendlyAuthError({ code: "email_exists" })).toMatch(/already has an account/);
    expect(friendlyAuthError({ message: "Token has expired or is invalid" })).toMatch(/wrong or expired/);
    expect(friendlyAuthError({ message: "email rate limit exceeded" })).toMatch(/Too many/);
    expect(friendlyAuthError(null)).toMatch(/try again/);
  });
});
