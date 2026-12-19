#!/usr/bin/env node
import { generateKeyHex } from "./crypto.mjs";

process.stdout.write(generateKeyHex() + "\n");
