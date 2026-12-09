/**
 * Locale-aware content loaders: `loadPaths(lang)`, `getPath(id, lang)`,
 * and `getSampleLabs(lang)`. Requested locales fall back per-file to `en`
 * so a missing translation never leaves a blank path or lab.
 */
import { describe, expect, it } from "vitest";
import { createLabLoader, getLab, getSampleLabs, SAMPLE_LABS } from "../../src/lab/samples";
import { createPathLoader, getPath, loadPaths } from "../../src/paths/loader";

const EN_PATH_A = {
  schema: "netpath/1",
  id: "path-a",
  title: "Path A (EN)",
  description: "English description A",
  courses: [
    {
      id: "c1",
      title: "Course 1",
      lessons: [{ id: "l1", type: "text", title: "Lesson 1", body: "Hello" }],
    },
  ],
};

const ID_PATH_A = {
  schema: "netpath/1",
  id: "path-a",
  title: "Path A (ID)",
  description: "Deskripsi Indonesia A",
  courses: [
    {
      id: "c1",
      title: "Kursus 1",
      lessons: [{ id: "l1", type: "text", title: "Pelajaran 1", body: "Halo" }],
    },
  ],
};

const EN_PATH_B = {
  schema: "netpath/1",
  id: "path-b",
  title: "Path B (EN)",
  description: "English description B",
  courses: [],
};

const EN_LAB = {
  schema: "netlab/1",
  meta: { title: "Lab One (EN)", difficulty: 1, tags: ["basics"] },
  topology: {
    devices: [{ id: "PC-A", kind: "pc", cell: [0, 0] }],
    links: [],
  },
  objectives: [
    {
      id: "o1",
      title: "Obj 1",
      text: "Check hostname",
      check: { type: "state", device: "PC-A", path: "hostname", op: "exists" },
    },
  ],
};

const ID_LAB = {
  ...EN_LAB,
  meta: { title: "Lab Satu (ID)", difficulty: 1, tags: ["basics"] },
};

describe("content loaders", () => {
  it("missing_locale_falls_back_to_english", () => {
    const loader = createPathLoader({
      "/content/en/paths/path-a.json": EN_PATH_A,
      "/content/en/paths/path-b.json": EN_PATH_B,
    });

    const idPaths = loader.loadPaths("id");
    expect(idPaths).toHaveLength(2);
    expect(idPaths.map((p) => p.title)).toEqual(["Path A (EN)", "Path B (EN)"]);

    // The real module-level loader ships EN + ID content: requesting `id`
    // returns the translated path (not the EN twin), and every path still
    // resolves (a per-file `id` twin exists for each `en` one shipped).
    const realEn = loadPaths("en");
    const realId = loadPaths("id");
    expect(realId).toHaveLength(realEn.length);
    expect(realId.map((p) => p.id)).toEqual(realEn.map((p) => p.id));
  });

  it("getPath resolves by id across locales", () => {
    const loader = createPathLoader({
      "/content/en/paths/path-a.json": EN_PATH_A,
      "/content/en/paths/path-b.json": EN_PATH_B,
      "/content/id/paths/path-a.json": ID_PATH_A,
    });

    expect(loader.getPath("path-a", "en")?.title).toBe("Path A (EN)");
    expect(loader.getPath("path-a", "id")?.title).toBe("Path A (ID)");
    // `path-b` has no `id` translation yet -> falls back per-file to `en`.
    expect(loader.getPath("path-b", "id")?.title).toBe("Path B (EN)");
    // Unknown id returns null.
    expect(loader.getPath("missing", "en")).toBeNull();
    expect(getPath("missing", "id")).toBeNull();
  });

  it("getSampleLabs returns parsed labs for a locale", () => {
    const labLoader = createLabLoader({
      "/content/en/labs/lab-one.json": EN_LAB,
      "/content/en/labs/lab-two.json": {
        ...EN_LAB,
        meta: { title: "Lab Two (EN)", difficulty: 2 },
      },
      "/content/id/labs/lab-one.json": ID_LAB,
    });

    expect(labLoader.getSampleLabs("en").map((l) => l.meta.title)).toEqual([
      "Lab One (EN)",
      "Lab Two (EN)",
    ]);
    // Per-file fallback: lab-one translated, lab-two falls back to EN.
    expect(labLoader.getSampleLabs("id").map((l) => l.meta.title)).toEqual([
      "Lab Satu (ID)",
      "Lab Two (EN)",
    ]);
    // Direct lookup uses the same per-file locale fallback contract.
    expect(labLoader.getLab("lab-one", "id")?.meta.title).toBe("Lab Satu (ID)");
    expect(labLoader.getLab("lab-two", "id")?.meta.title).toBe("Lab Two (EN)");
    expect(labLoader.getLab("missing", "en")).toBeNull();
    // The module-level loader resolves a shipped lab by its filename stem.
    expect(getLab("vlan-basics", "en")?.meta.title).toBe(
      "VLAN Basics: PC-to-PC Connectivity",
    );
    expect(getLab("vlan-basics", "id")?.meta.title).toBe(
      "Dasar VLAN: Konektivitas Antar-PC",
    );

    // Real shipped labs under content/en/labs/ load and validate via getSampleLabs.
    const realEn = getSampleLabs("en");
    expect(realEn).toHaveLength(13);
    expect(realEn).toEqual(SAMPLE_LABS);
    // Every shipped lab has an `id` twin, so `id` resolves all too.
    expect(getSampleLabs("id")).toHaveLength(13);

    // Historical sample order (index-based picker selection depends on it):
    // success-criterion, vlan-basics, static-routing first, then the newer
    // labs appended alphabetically — and identical id order per locale.
    expect(realEn.map((l) => l.meta.title)).toEqual([
      "Inter-VLAN Routing with Router-on-a-Stick",
      "VLAN Basics: PC-to-PC Connectivity",
      "Static Routing Between Two LANs",
      "Prove a Deny ACL Works",
      "Automatic Addressing with DHCP",
      "Protect a Server with a Firewall",
      "Host Addressing and the Default Gateway",
      "NAT Overload (PAT) at the Edge",
      "Dynamic Routing with OSPF",
      "Spanning Tree and Loop Prevention",
      "VLAN Trunking Between Two Switches",
      "Web Server Availability (TCP/UDP)",
      "Wireless Access: SSID and Client Join",
    ]);
    // Same ids in the same order per locale; only the human titles differ.
    const realId = getSampleLabs("id");
    expect(realId.map((l) => l.meta.title)).toEqual([
      "Routing Antar-VLAN dengan Router-on-a-Stick",
      "Dasar VLAN: Konektivitas Antar-PC",
      "Rute Statis Antara Dua LAN",
      "Buktikan ACL Deny Bekerja",
      "Pengalamatan Otomatis dengan DHCP",
      "Lindungi Server dengan Firewall",
      "Pengalamatan Host dan Default Gateway",
      "NAT Overload (PAT) di Tepi Jaringan",
      "Routing Dinamis dengan OSPF",
      "Spanning Tree dan Pencegahan Loop",
      "VLAN Trunking Antara Dua Switch",
      "Ketersediaan Web Server (TCP/UDP)",
      "Akses Nirkabel: SSID dan Join Client",
    ]);
  });
});
