// Stop: block "done" while the standard profile fails (capped). Logic: hooks.mjs.
import { main, stopGate } from './hooks.mjs';

main('stop-gate', stopGate);
