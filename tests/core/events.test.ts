import { describe, expect, it } from "vitest";
import { EventQueue } from "../../src/core/events";

describe("EventQueue", () => {
  it("runs events in (time, insertion) order", () => {
    const q = new EventQueue();
    const order: string[] = [];
    q.schedule(10, () => order.push("b"));
    q.schedule(5, () => order.push("a"));
    q.schedule(10, () => order.push("c"));
    let e;
    while ((e = q.next())) e.run();
    expect(order).toEqual(["a", "b", "c"]);
  });

  it("exposes the next event time without popping", () => {
    const q = new EventQueue();
    q.schedule(7, () => {});
    expect(q.nextTime).toBe(7);
    expect(q.size).toBe(1);
  });
});
