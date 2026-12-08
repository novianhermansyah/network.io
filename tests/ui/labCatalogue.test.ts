/**
 * P4 T1 — the local lab catalogue and gallery filtering.
 *
 * Three contracts:
 * - every shipped lab is catalogued in both locales (id space matches the
 *   loader's `getSampleLabIds`, so a new lab cannot silently go uncatalogued);
 * - the requested locale wins and `en` fills the gaps per entry;
 * - searching/topic-filtering narrows the gallery WITHOUT changing the
 *   index a click loads (selection indexes the full list, not the filtered).
 */
import { describe, expect, it, vi } from "vitest";
import { getSampleLabIds, getSampleLabs } from "../../src/lab/samples";
import type { LabDoc } from "../../src/lab/schema";
import { catalogueTopics, getCatalogue } from "../../src/ui/catalogue";
import {
  filterSamples,
  listSamples,
  selectSample,
} from "../../src/ui/panels/LabSamplePicker";

describe("lab catalogue files", () => {
  it("catalogues every shipped lab id in en and id", () => {
    const ids = getSampleLabIds("en");
    expect(ids.length).toBeGreaterThan(0);
    for (const lang of ["en", "id"]) {
      const catalogue = getCatalogue(lang);
      for (const id of ids) {
        const entry = catalogue[id];
        expect(entry, `missing ${lang} catalogue entry for ${id}`).toBeDefined();
        expect(entry.topic.length).toBeGreaterThan(0);
      }
    }
  });

  it("keeps the en and id catalogues the same id set", () => {
    expect(Object.keys(getCatalogue("id")).sort()).toEqual(
      Object.keys(getCatalogue("en")).sort(),
    );
  });

  it("uses the requested locale's text", () => {
    expect(getCatalogue("en")["vlan-basics"].topic).toBe("VLAN Basics");
    expect(getCatalogue("id")["vlan-basics"].topic).toBe("VLAN Dasar");
  });

  it("falls back to en per entry for an unknown locale", () => {
    expect(getCatalogue("xx")).toEqual(getCatalogue("en"));
  });

  it("lists distinct topics in catalogue order", () => {
    const topics = catalogueTopics(getCatalogue("en"));
    expect(new Set(topics).size).toBe(topics.length);
    expect(topics).toContain("VLAN Basics");
    expect(topics).toContain("Static Routing");
  });
});

describe("gallery entries", () => {
  it("index-aligns entries with the loader's lab ids", () => {
    const ids = getSampleLabIds("en");
    const entries = listSamples("en");
    expect(entries.map((e) => e.id)).toEqual(ids);
    entries.forEach((entry, i) => {
      expect(entry.index).toBe(i);
      expect(entry.title).toBe(getSampleLabs("en")[i].meta.title);
    });
  });

  it("carries topic and description from the catalogue", () => {
    const entry = listSamples("en").find((e) => e.id === "vlan-basics");
    expect(entry).toBeDefined();
    expect(entry!.topic).toBe("VLAN Basics");
    expect(entry!.description).toContain("VLAN 10");
  });

  it("localizes topics with the active language", () => {
    const entry = listSamples("id").find((e) => e.id === "vlan-basics");
    expect(entry!.topic).toBe("VLAN Dasar");
  });
});

describe("filterSamples", () => {
  const entries = listSamples("en");

  it("returns every entry for an empty query and null topic", () => {
    expect(filterSamples(entries, "", null)).toHaveLength(entries.length);
    expect(filterSamples(entries, "   ", null)).toHaveLength(entries.length);
  });

  it("matches the title case-insensitively", () => {
    expect(filterSamples(entries, "vlan basic", null).map((e) => e.id)).toEqual([
      "vlan-basics",
    ]);
  });

  it("matches the topic", () => {
    expect(
      filterSamples(entries, "static routing", null).map((e) => e.id),
    ).toContain("static-routing");
  });

  it("matches the description", () => {
    // "SVI" appears only in the inter-VLAN lab's description.
    expect(filterSamples(entries, "svi", null).map((e) => e.id)).toContain(
      "success-criterion-inter-vlan",
    );
  });

  it("filters by topic exactly", () => {
    const shown = filterSamples(entries, "", "VLAN Trunking");
    expect(shown).toHaveLength(1);
    expect(shown[0].id).toBe("vlan-trunking");
  });

  it("returns empty when nothing matches", () => {
    expect(filterSamples(entries, "no-such-lab-anywhere", null)).toEqual([]);
  });
});

describe("selection stays index-stable under filtering", () => {
  it("loads the same doc whether or not a filter is active", () => {
    const entries = listSamples("en");
    const target = entries.find((e) => e.id === "static-routing")!;
    const loadFiltered = vi.fn<(doc: LabDoc) => void>();
    const loadFull = vi.fn<(doc: LabDoc) => void>();

    const shownEntry = filterSamples(entries, "static", null).find(
      (e) => e.id === "static-routing",
    )!;
    selectSample(shownEntry.index, loadFiltered, "en");
    selectSample(target.index, loadFull, "en");

    expect(loadFiltered).toHaveBeenCalledTimes(1);
    expect(loadFiltered).toHaveBeenCalledWith(getSampleLabs("en")[target.index]);
    expect(loadFiltered.mock.calls[0][0]).toBe(loadFull.mock.calls[0][0]);
  });
});