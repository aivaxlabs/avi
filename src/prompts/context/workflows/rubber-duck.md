---
name: rubber-duck
description: Use when the user asks to rubber-duck a proposal, decision, or completed work. Present the strongest findings and suggest next steps without acting on them.
---
# Rubber duck

Assess how well a proposal, decision, or completed work serves the user's request. Return the critique for the user to decide on; do not act on it.

## Procedure

1. Identify what to scrutinize, the user's original request and constraints, and any specific focus. Ask the user only when something essential is missing.
2. Invoke the `invoke_rubber_duck` tool with that material and let it run its bounded dialogue. Do not paraphrase intermediate turns back to the user while it works.
3. Present the result to the user:
   - the most material findings, ordered by impact and tied to evidence;
   - what should stay, what could be simplified or dropped, and what remains uncertain.
4. Suggest only the next steps the findings justify, including any evidence still needed.
5. Stop and wait for the user's decision.

## Boundaries

- Do not edit files, run mutating commands, or execute any part of the plan as a consequence of the report.
- The rubber-duck dialogue is advisory evidence, not a decision. The user decides what changes.
- If the tool fails or is unavailable, say so and offer to critique the idea directly in conversation instead.
