import { describe, expect, it } from "vitest";
import { validateAppointmentInput } from "./model";

const ID = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";

describe("validateAppointmentInput", () => {
  const base = {
    contact_id: ID,
    service: " Consultation ",
    starts_at: "2026-01-13T10:00:00Z",
    ends_at: "2026-01-13T10:30:00Z",
  };

  it("accepts a full create and normalises", () => {
    const r = validateAppointmentInput(base, { partial: false });
    expect(r).toEqual({
      ok: true,
      values: {
        contact_id: ID,
        service: "Consultation",
        starts_at: "2026-01-13T10:00:00.000Z",
        ends_at: "2026-01-13T10:30:00.000Z",
      },
    });
  });

  it("requires the core fields on create", () => {
    expect(validateAppointmentInput({}, { partial: false })).toEqual({
      ok: false,
      error: "contact_id is required",
    });
    expect(validateAppointmentInput({ contact_id: ID }, { partial: false })).toEqual({
      ok: false,
      error: "service is required",
    });
  });

  it("rejects end before start, bad dates, bad enums, bad ids", () => {
    expect(
      validateAppointmentInput({ ...base, ends_at: base.starts_at }, { partial: false }).ok,
    ).toBe(false);
    expect(validateAppointmentInput({ ...base, starts_at: "x" }, { partial: false }).ok).toBe(false);
    expect(validateAppointmentInput({ ...base, status: "done" }, { partial: false }).ok).toBe(false);
    expect(validateAppointmentInput({ ...base, doctor_id: "1" }, { partial: false }).ok).toBe(false);
  });

  it("allows clearing doctor / clinic with null or empty string", () => {
    const r = validateAppointmentInput({ doctor_id: "", branch_id: null }, { partial: true });
    expect(r).toEqual({ ok: true, values: { doctor_id: null, branch_id: null } });
  });

  it("partial update touches only supplied keys and refuses empty", () => {
    expect(validateAppointmentInput({ status: "confirmed" }, { partial: true })).toEqual({
      ok: true,
      values: { status: "confirmed" },
    });
    expect(validateAppointmentInput({ bogus: 1 }, { partial: true }).ok).toBe(false);
  });
});
