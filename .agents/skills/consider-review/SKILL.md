---
name: consider-review
description: Review PR feedback and address comments
argument-hint: [PR number, optional]
---

# consider review

check PR feedback and address it.

## process

1. **find the PR**
   - if number provided: use it
   - otherwise: `tangled pull list -R plyr.fm/plyr.fm` and match the branch

2. **gather all feedback**: `tangled pull view NNN --comments -R plyr.fm/plyr.fm`

3. **summarize feedback**:
   - blocking issues (changes requested)
   - suggestions (nice to have)
   - questions needing response

4. **for each item**:
   - if code change needed: make the fix
   - if clarification needed: draft a response
   - if disagreement: explain your reasoning

5. **report** what you addressed and what needs discussion
