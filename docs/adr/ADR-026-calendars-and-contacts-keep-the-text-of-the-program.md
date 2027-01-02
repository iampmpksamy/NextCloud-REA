# ADR-026: Calendars and contacts keep the text of the program

**Status:** Proposed, 2027-01-01. Built with M06. Adds to ADR-020 (open standards) and ADR-021 (spaces).

## Context
Calendars and contacts are changed in the browser and by programs over CalDAV and CardDAV. Each program writes fields that others do not know. M06.02 asks that no field gets lost.

## Decision
- The iCalendar or vCard text is what is stored, byte for byte. Beside it are only columns that can be worked out from it again: time, kind, name for lists.
- The browser changes single lines in this text and leaves all others.
- A calendar or address book belongs to a space, like files. Members change entries, owners and managers the calendar itself. There is no sharing of a single calendar.
- Every change counts up a revision of the calendar. Programs ask for what came after it. Deleted names are kept for a while; after that the program is told to begin anew.
- Every change says which state it has seen. If there is a newer one, it is refused.
- An app password opens either files or calendars and contacts.
- Going back to an earlier state on the running server does not touch them. They go with the people, not with the files.
- Dates of repeating events are worked out by code of this project, with an end to the work for each question.

## Rejected alternatives
- Columns for every field: whatever has no column is lost on the way back.
- A ready CalDAV server beside ours: a second place for people, rights and backup.
- Files in a folder: an event would be seen in Files, count towards the storage limit, and each change would keep a version for 90 days.

## Consequences
What a list needs in addition has to be worked out from the texts again, in a step of the database. There is no trash and no older version of an event. Deleting a calendar or a workspace is final, and the page says so.
