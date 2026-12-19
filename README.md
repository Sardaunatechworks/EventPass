# EventPass V2 Documentation Pack

This folder contains the two primary documents for planning and
executing EventPass Version 2.

## Documents

1.  **[EventPass V2 Product & Engineering
    Blueprint](EventPass_V2_Blueprint.md)**\
    Defines the product vision, architecture, system design, modules,
    Supabase foundations, country expansion, security, and
    implementation roadmap.

2.  **[EventPass V2 Master Implementation
    Prompt](EventPass_V2_Master_Implementation_Prompt.md)**\
    A repository-aware prompt for a coding agent. It instructs the agent
    to audit the existing EventPass codebase first, preserve V1
    functionality and data, and implement V2 incrementally.

## Recommended usage

1.  Read the blueprint to understand the intended V2 product and
    architecture.
2.  Open the existing EventPass repository in your coding environment.
3.  Provide the master implementation prompt to your coding agent.
4.  Require the agent to complete the repository and Supabase audit
    before making major changes.
5.  Review the audit and implementation plan before approving
    production-impacting migrations.

## Important

These documents describe the target architecture and implementation
approach. They do not prove that any feature has already been
implemented. The actual schema, migrations, integrations and execution
plan must be reconciled with the current EventPass repository and
Supabase project.
