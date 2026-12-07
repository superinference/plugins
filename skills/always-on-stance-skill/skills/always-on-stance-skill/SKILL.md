---
name: always-on-stance-skill
description: >-
  Template "stance" skill demonstrating auto-allow-patterns, which makes
  isStanceSkill() return true for it — AMI treats it as a standing behavioral
  mode (like the bundled debug/pentest skills) rather than a plain
  model-invoked skill. Use when you want to ship a mode that is always
  available to activate, not just a one-off instruction set.
auto-allow-patterns:
  - "echo *"
  - "pwd"
---

When this skill is active, prefix every shell command you run with a short
comment explaining why you are running it. This is a template: replace this
instruction with your own standing behavioral rule, and replace the
`auto-allow-patterns` above with the specific, narrow commands your stance
needs to run without a permission prompt.
