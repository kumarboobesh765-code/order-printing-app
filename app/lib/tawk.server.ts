// Server-side Tawk.to config: reads TAWK_PROPERTY_ID /
// TAWK_WIDGET_ID from the environment (see lib/tawk.ts).
import { resolveTawkConfig, type TawkConfig } from "./tawk";

let warned = false;

export function getTawkConfig(): TawkConfig | null {
  const config = resolveTawkConfig(process.env);
  if (!config && process.env.TAWK_PROPERTY_ID && !warned) {
    warned = true;
    console.warn(
      "TAWK_PROPERTY_ID is set but not a valid Tawk property id — support chat disabled.",
    );
  }
  return config;
}
