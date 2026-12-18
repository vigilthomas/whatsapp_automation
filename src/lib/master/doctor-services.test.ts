import { describe, expect, it } from "vitest";

import { leftWithNobody, picksOf, planChanges, validMinutes, type ServiceLink } from "./doctor-services";

const link = (id: string, doctor_id: string, service_id: string, over: Partial<ServiceLink> = {}): ServiceLink => ({
  id,
  doctor_id,
  service_id,
  duration_min: null,
  notes: null,
  is_active: true,
  ...over,
});

const links = [
  link("1", "arjun", "cleaning"),
  link("2", "arjun", "root", { duration_min: 90, notes: "Mornings" }),
  link("3", "arjun", "braces", { is_active: false, duration_min: 20 }),
  link("4", "kavya", "cleaning"),
];

describe("picksOf", () => {
  it("ticks only the doctor's active services", () => {
    expect(picksOf(links, "arjun")).toEqual({
      cleaning: { minutes: null, notes: "" },
      root: { minutes: 90, notes: "Mornings" },
    });
    expect(picksOf(links, "nobody")).toEqual({});
  });
});

describe("planChanges", () => {
  it("saves nothing when nothing changed", () => {
    expect(planChanges(links, "arjun", picksOf(links, "arjun"))).toEqual({ add: [], update: [], added: [], removed: [] });
  });

  it("adds a new service, switches an old one back on, and switches an unticked one off", () => {
    const plan = planChanges(links, "arjun", {
      cleaning: { minutes: null, notes: "" },
      braces: { minutes: 20, notes: "" },
      whitening: { minutes: 45, notes: "" },
    });
    expect(plan.add).toEqual([{ service_id: "whitening", duration_min: 45 }]);
    expect(plan.update).toEqual([
      { id: "3", values: { is_active: true } },
      { id: "2", values: { is_active: false } },
    ]);
    expect(plan.added).toEqual(["braces", "whitening"]);
    expect(plan.removed).toEqual(["root"]);
  });

  it("saves only the time or note that changed, and back to the default", () => {
    expect(
      planChanges(links, "arjun", { cleaning: { minutes: 30, notes: "" }, root: { minutes: null, notes: " Mornings " } }).update,
    ).toEqual([
      { id: "1", values: { duration_min: 30 } },
      { id: "2", values: { duration_min: null } },
    ]);
  });

  it("never touches another doctor", () => {
    expect(planChanges(links, "kavya", {}).update).toEqual([{ id: "4", values: { is_active: false } }]);
  });
});

describe("leftWithNobody", () => {
  it("names services whose last doctor is taken off", () => {
    expect(leftWithNobody(links, "arjun", ["cleaning", "root"])).toEqual(["root"]);
  });
});

describe("validMinutes", () => {
  it("takes the default or 5 minutes to 12 hours", () => {
    expect([null, 5, 720].every(validMinutes)).toBe(true);
    expect([0, 4, 721].some(validMinutes)).toBe(false);
  });
});
