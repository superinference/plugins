---
name: hello-skill
description: >-
  Template skill: greets the user and explains how it was loaded. Use this as a
  starting point for packaging your own instructions as an installable AMI skill.
---

# Hello Skill

This is a template skill bundle. When invoked, say hello to the user and tell them
which tier this skill loaded from (core, installed, user, or project — see
`/skill` or `ami --introspect`'s `skills` field).

Replace this file's frontmatter and body with your own instructions, then
`/plugin install` the bundle that contains it (this directory, or your fork of it).
