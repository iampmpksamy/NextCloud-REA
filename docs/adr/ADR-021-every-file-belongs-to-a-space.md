# ADR-021: Every file belongs to a space

**Status:** Accepted with M01-R2, 2026-12-23. Applies from M02.

## Context
The prototype ties each file to one person. Workspace files must not disappear when a member leaves, and shares must reach every device.

## Decision
- A space is either personal, with one owner, or a workspace with members. Files, storage limit and change counter belong to the space, no longer to the person.
- A share points to a file or folder and to one person or one workspace.
- A client first asks which spaces and shares it may see, then reads the changes of each one. For a shared folder it gets only changes inside that folder. An item that leaves the folder, or a share that ends, is reported too. An item that enters is reported with everything in it.
- When access ends, the client stops and all files stay on the computer. (Changed by the owner on 28 December 2026. Before: the client moves unsent edits to the personal space and removes the rest.)
- Removing a person asks who receives the personal space. Workspace files are not touched. The last owner of a workspace must name another first.

## Rejected alternatives
- Workspace files owned by one member: they would hang on that account.
- One counter for the whole server: everybody would see how busy others are, and all changes would wait for each other.

## Consequences
The prototype's owner column is replaced before the first release, while no real data exists. Every file query checks space membership or a share, in one place.
