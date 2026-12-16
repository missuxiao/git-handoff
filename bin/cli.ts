#!/usr/bin/env node
import { run } from '../src/commands/run.js';
await run(process.argv.slice(2));
