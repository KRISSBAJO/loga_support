// The employee portal and the customer help center are the same pages on two
// hostnames: <workspace>.team.<domain> and <workspace>.help.<domain>. A
// workspace's own domain is always its customer help center. The address is
// read once, before any of these pages is loaded (see surface.ts).
import { surface } from "../surface.ts";

export const employeePortal = surface() === "team";
