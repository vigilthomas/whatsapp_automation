import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: { code?: string; message: string } | null };

const mocks = vi.hoisted(() => ({ tables: {} as Record<string, unknown> }));

/** A query builder that ignores its filters and answers with the table's result. */
vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const query: unknown = new Proxy(
        {},
        {
          get: (_target, method) =>
            method === "then"
              ? (resolve: (r: unknown) => void) => resolve(mocks.tables[table] ?? { data: [], error: null })
              : () => query,
        },
      );
      return query;
    },
  }),
}));
vi.mock("@/lib/flows/meta-send", () => ({
  engineSendInteractiveButtons: vi.fn(),
  engineSendInteractiveList: vi.fn(),
  engineSendText: vi.fn(),
}));

import { loadDeps } from "./runner";
import { parseBookingConfig } from "./settings";

const load = () => loadDeps({ accountId: "acc", contactId: "con" }, parseBookingConfig(null));
const failed = (code: string): Result => ({ data: null, error: { code, message: `failed ${code}` } });

beforeEach(() => {
  mocks.tables = {
    services: { data: [{ id: "s1", name: "Check-up", duration_min: 20, buffer_min: 0 }], error: null },
    doctors: { data: [{ id: "d1", name: "Dr. A", branch_id: "b1", user_id: null }], error: null },
    branches: { data: [{ id: "b1", is_active: true, deleted_at: null }], error: null },
    contacts: { data: { name: "Asha" }, error: null },
  };
});

describe("loadDeps", () => {
  it("loads the bookable doctors and services", async () => {
    const deps = await load();
    expect(deps.doctors.map((d) => d.id)).toEqual(["d1"]);
    expect(deps.services).toHaveLength(1);
  });

  it("still allows a business that really has no doctors", async () => {
    mocks.tables.doctors = { data: [], error: null };
    expect((await load()).doctors).toEqual([]);
  });

  // An empty list means "no doctors, any open hour is free", so a failed
  // query must never look like one.
  it.each(["services", "doctors", "branches", "doctor_services", "user_leaves"])(
    "refuses to go on when %s can't be read",
    async (table) => {
      mocks.tables[table] = failed("57014");
      await expect(load()).rejects.toMatchObject({ code: "57014" });
    },
  );

  it.each(["42P01", "42703", "PGRST204", "PGRST205"])(
    "treats links and leaves as empty before their migration (%s)",
    async (code) => {
      mocks.tables.doctor_services = failed(code);
      mocks.tables.user_leaves = failed(code);
      const deps = await load();
      expect(deps.doctorServices).toEqual([]);
      expect(deps.leaves).toEqual([]);
    },
  );
});
