import { describe, expect, it } from "vitest";

import { atOpenBranches, closedEveryDay, leavesOfDoctors } from "./availability";
import { parseBookingConfig } from "./settings";
import { candidateDays } from "./slots";

describe("atOpenBranches", () => {
  const people = [{ id: "a", branch_id: "aluva" }, { id: "t", branch_id: "thrissur" }, { id: "x", branch_id: null }];
  const on = (id: string) => ({ id, is_active: true, deleted_at: null });

  it("leaves out people whose branch is switched off or deleted", () => {
    expect(atOpenBranches(people, [on("aluva"), on("thrissur")])).toHaveLength(3);
    expect(atOpenBranches(people, [on("aluva"), { ...on("thrissur"), is_active: false }]).map((p) => p.id)).toEqual(["a", "x"]);
    expect(atOpenBranches(people, [{ ...on("aluva"), deleted_at: "2026-12-01" }, on("thrissur")]).map((p) => p.id)).toEqual(["t", "x"]);
  });

  it("keeps everyone when the branches couldn't be read", () => {
    expect(atOpenBranches(people, [])).toHaveLength(3);
  });
});

it("closedEveryDay leaves no day to book", () => {
  const config = parseBookingConfig(null);
  const now = new Date("2026-12-17T04:00:00Z");
  expect(candidateDays(config, now).length).toBeGreaterThan(0);
  expect(candidateDays(closedEveryDay(config), now)).toEqual([]);
});

describe("leavesOfDoctors", () => {
  const doctors = [{ id: "d1", user_id: "u1" }, { id: "d2", user_id: null }];
  const row = { user_id: null, starts_on: "2026-12-24", ends_on: "2026-12-24", leave_type: "full", late_minutes: null };

  it("counts leave given to a login, and to someone without one", () => {
    expect(leavesOfDoctors([{ ...row, user_id: "u1" }, { ...row, doctor_id: "d2" }], doctors).map((l) => l.doctor_id)).toEqual(["d1", "d2"]);
  });

  it("still counts leave given before they got a login", () => {
    expect(leavesOfDoctors([{ ...row, doctor_id: "d1" }], doctors)).toHaveLength(1);
  });

  it("skips people who aren't booked, and reads rows from before migration 074", () => {
    expect(leavesOfDoctors([{ ...row, user_id: "reception" }, { ...row, doctor_id: "gone" }], doctors)).toEqual([]);
    expect(leavesOfDoctors([{ user_id: "u1", starts_on: "2026-12-24", ends_on: "2026-12-25" }], doctors)).toEqual([
      { doctor_id: "d1", starts_on: "2026-12-24", ends_on: "2026-12-25", leave_type: "full", late_minutes: null },
    ]);
  });
});
