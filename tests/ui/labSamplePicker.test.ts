/**
 * The sample-lab picker's pure part: `listSamples` maps `SAMPLE_LABS`
 * onto selectable entries (index/title/difficulty/tags), and `selectSample`
 * routes an entry's index to a `loadLab`-shaped callback with the doc.
 * Index-based selection into `SAMPLE_LABS` keeps the mapping stable and
 * free of DOM dependencies.
 */
import { describe, expect, it, vi } from "vitest";
import { SAMPLE_LABS } from "../../src/lab/samples";
import type { LabDoc } from "../../src/lab/schema";
import {
  listSamples,
  selectSample,
} from "../../src/ui/panels/LabSamplePicker";

describe("LabSamplePicker", () => {
  it("sample picker maps SAMPLE_LABS to selectable entries", () => {
    const entries = listSamples();
    expect(entries).toHaveLength(SAMPLE_LABS.length);
    entries.forEach((entry, i) => {
      const meta = SAMPLE_LABS[i].meta;
      expect(entry.index).toBe(i);
      expect(entry.title).toBe(meta.title);
      expect(entry.difficulty).toBe(meta.difficulty);
      expect(entry.tags).toEqual(meta.tags);
    });
  });

  it("selecting an entry calls loadLab with the sample doc", () => {
    const loadLab = vi.fn<(doc: LabDoc) => void>();
    selectSample(0, loadLab);
    expect(loadLab).toHaveBeenCalledTimes(1);
    expect(loadLab).toHaveBeenCalledWith(SAMPLE_LABS[0]);
  });
});
