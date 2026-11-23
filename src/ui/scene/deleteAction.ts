import type { EndpointRef } from "../../core/types";

/** What the Delete key should do, given the current selection and event. */
export type DeleteAction =
  | { kind: "remove-cable"; ref: EndpointRef }
  | { kind: "remove-device"; id: string }
  | { kind: "none" };

/**
 * Whether a keyboard event's target is a text-entry surface (input,
 * textarea — including xterm's hidden helper textarea — or a contenteditable
 * element). Used to skip device/cable removal while the user is typing in a
 * panel or the console.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return (
    el !== null &&
    (el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.isContentEditable === true)
  );
}

/**
 * The Delete key's action: remove the selected cable, else the selected
 * device, else nothing — never while the user is typing. A selected cable
 * takes precedence because cable and device selections are kept mutually
 * exclusive in the scene (picking one clears the other).
 */
export function deleteAction(
  key: string,
  target: EventTarget | null,
  selectedCable: EndpointRef | null,
  selectedId: string | null,
): DeleteAction {
  if (key !== "Delete" || isEditableTarget(target)) return { kind: "none" };
  if (selectedCable) return { kind: "remove-cable", ref: selectedCable };
  if (selectedId) return { kind: "remove-device", id: selectedId };
  return { kind: "none" };
}
