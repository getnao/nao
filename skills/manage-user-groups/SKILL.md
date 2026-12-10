---
name: manage-user-groups
description: Create and maintain a nao project's groups.yaml file.
---

# Manage user groups

Use this skill when an administrator wants to move user-group settings from the nao UI into `groups.yaml`, or edit an existing file.

## Workflow

1. Ask the administrator to open User group settings and use **Download YAML**. Every project starts with UI-managed groups; the downloaded file preserves their stable identities, memberships and settings.
2. Put the downloaded file at the project root, next to `nao_config.yaml`.
3. Edit only the keys already present in the downloaded file. `nao group lint` rejects unknown keys and names the group and path of each error.
4. Run `nao group format`, then `nao group lint`.
5. Review the changes with Git.
6. Commit the file and run `nao deploy`. The first valid apply switches the project permanently to code management.

Never construct the initial file from memory when the UI already contains groups. Downloading first lets nao adopt the existing database rows, preserving shares, budgets and history.

## Important behavior

- `all_users` is required. It represents every project user and cannot declare a name, email list or SSO mapping.
- `default` is optional and only supplies inherited settings.
- Every custom `id` is stable and snake_case. Changing it archives the old group and creates a new one.
- `name` is only the UI label and may change.
- `list_of_emails` never sends invitations. Unknown addresses remain pending until the user gets project access.
- Lists replace inherited lists; they are not merged.
- Removing a custom group archives it and revokes its access without deleting its records.
- Once code management has been activated, deleting `groups.yaml` is an error and does not restore UI management.
- Once code management is active, `groups.yaml` is the reference for protected tables too: the Security settings are read-only.
- `protected_tables` declares the tables that policies protect, split like `policies`: each `rows` entry lists the `filter_columns` that `policies.rows` may filter on, and each `columns` entry lists the `hidden_columns` that stay hidden unless `policies.columns` grants them. A new protected column and the policies granting it ship in one deploy. Without the section, the last applied tables stay in place; `protected_tables: {}` removes every protection.
- Without `protected_tables`, `nao group lint` cannot check row and column policies; the server checks them against the last applied tables. The downloaded file already includes the section when the project has protected tables.
- An invalid file is rejected before its settings are applied.

## Commands

```bash
nao group format
nao group lint
nao deploy
```

The `groups` command is an alias of `group`.
