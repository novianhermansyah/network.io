/**
 * Shared primitive types for the network simulation core.
 */

/** MAC address in lowercase colon form, e.g. `aa:bb:cc:dd:ee:ff`. */
export type Mac = string;

/** IPv4 address as a dotted quad, e.g. `10.0.0.1`. */
export type Ipv4 = string;

/** IPv4 network prefix, e.g. `10.0.0.0/24`. */
export type Ipv4Prefix = string;

/** Identifier of a port on a device. */
export type PortId = string;

/** Kinds of device the simulator models. */
export type DeviceKind = "pc" | "switch" | "router";

/** One specific port on one specific device. */
export interface EndpointRef {
  deviceId: string;
  port: PortId;
}
