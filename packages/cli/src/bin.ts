#!/usr/bin/env node
import { CLI_VERSION } from "./version.js";

// Stub entry point; real commands arrive in P0-07.
process.stdout.write(`kdsah-hq ${CLI_VERSION}\n`);
