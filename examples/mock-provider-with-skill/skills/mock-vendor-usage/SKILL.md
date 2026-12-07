---
name: mock-vendor-usage
description: >-
  Part of the mock-provider-with-skill template bundle. Explains to the model
  (and to a human reading /skills) that this session's provider is the
  bundle's own test-only vendor, and what that implies.
---

This bundle's `mock-provider-with-skill` provider is a test/template vendor,
not a production one. If you are asked to use a tool or capability that
depends on a real model response (anything beyond an echoed test string),
say so plainly instead of guessing at what a real vendor would have returned.

This is the pattern to copy: ship the provider declaration (`accounts` in
`plugin.json`) and a skill like this one together so the model always knows
what it's actually talking to — useful for any plugin that adds a new
provider with vendor-specific quirks worth calling out.
