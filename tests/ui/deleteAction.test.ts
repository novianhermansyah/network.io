import { describe, expect, it } from "vitest";
import {
  deleteAction,
  isEditableTarget,
} from "../../src/ui/scene/deleteAction";
import type { EndpointRef } from "../../src/core/types";

const cable: EndpointRef = { deviceId: "R-1", port: "Gi0/0" };

/** A non-editable event target (e.g. the 3D canvas). */
const canvasTarget = { tagName: "CANVAS" } as unknown as EventTarget;
/** xterm's hidden helper textarea (and any input). */
const textareaTarget = { tagName: "TEXTAREA" } as unknown as EventTarget;
const inputTarget = { tagName: "INPUT" } as unknown as EventTarget;
const editableDiv = {
  tagName: "DIV",
  isContentEditable: true,
} as unknown as EventTarget;

describe("deleteAction", () => {
  it("removes the selected device when Delete is pressed (manual check 1)", () => {
    expect(deleteAction("Delete", canvasTarget, null, "R-1")).toEqual({
      kind: "remove-device",
      id: "R-1",
    });
  });

  it("removes only the selected cable when Delete is pressed (manual check 2)", () => {
    expect(deleteAction("Delete", canvasTarget, cable, null)).toEqual({
      kind: "remove-cable",
      ref: cable,
    });
  });

  it("does nothing while the user is typing (manual check 3)", () => {
    // xterm's hidden textarea, a text input, and a contenteditable block
    // all swallow Delete so the topology is untouched.
    expect(deleteAction("Delete", textareaTarget, null, "R-1")).toEqual({
      kind: "none",
    });
    expect(deleteAction("Delete", inputTarget, cable, null)).toEqual({
      kind: "none",
    });
    expect(deleteAction("Delete", editableDiv, null, "R-1")).toEqual({
      kind: "none",
    });
  });

  it("does nothing with no selection or a non-Delete key", () => {
    expect(deleteAction("Delete", canvasTarget, null, null)).toEqual({
      kind: "none",
    });
    expect(deleteAction("Backspace", canvasTarget, null, "R-1")).toEqual({
      kind: "none",
    });
  });

  it("prefers the cable when both happen to be selected", () => {
    expect(deleteAction("Delete", canvasTarget, cable, "R-1")).toEqual({
      kind: "remove-cable",
      ref: cable,
    });
  });
});

describe("isEditableTarget", () => {
  it("flags text-entry surfaces only", () => {
    expect(isEditableTarget(textareaTarget)).toBe(true);
    expect(isEditableTarget(inputTarget)).toBe(true);
    expect(isEditableTarget(editableDiv)).toBe(true);
    expect(isEditableTarget(canvasTarget)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});
