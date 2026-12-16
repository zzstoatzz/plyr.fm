// Which parts of someone's page a viewer sees. The owner sees everything; anyone
// else sees only what exists, and likes only when the owner chose to show them.

export const PROFILE_SECTIONS = ['tracks', 'albums', 'playlists', 'likes'] as const;
export type ProfileSection = typeof PROFILE_SECTIONS[number];

/** a section's first page as a visitor would see it (unavailable albums and playlists left out) */
export interface SectionPage { count: number; loading: boolean; error: boolean }

export interface ProfileInput {
  /** the signed-in account is known; until then nobody is the owner */
  authReady: boolean;
  owner: boolean;
  /** the owner is looking at their page the way visitors see it */
  asVisitor: boolean;
  showLikes: boolean;
  pages: Record<ProfileSection, SectionPage>;
  /** the tab the address asks for, if any */
  requested?: string | null;
}

export type ProfileInvite = { kind: 'nothing' | 'likes'; hasLikes: boolean };

export interface ProfileView {
  /** false while the page can't yet say which tabs exist */
  ready: boolean;
  sections: ProfileSection[];
  selected?: ProfileSection;
  /** sections whose first page may be loaded for this viewer */
  fetch: ProfileSection[];
  /** owner only: what visitors are missing, shown above the tabs */
  invite?: ProfileInvite;
}

const PUBLIC: ProfileSection[] = ['tracks', 'albums', 'playlists'];

function settled(pages: ProfileInput['pages'], sections: ProfileSection[]) {
  return sections.every(section => !pages[section].loading || pages[section].count > 0 || pages[section].error);
}

function present(pages: ProfileInput['pages'], sections: ProfileSection[]) {
  return sections.filter(section => pages[section].count > 0 || pages[section].error);
}

function pick(sections: ProfileSection[], requested?: string | null) {
  return sections.find(section => section === requested) ?? sections[0];
}

export function profileSections({ authReady, owner, asVisitor, showLikes, pages, requested }: ProfileInput): ProfileView {
  const visitorCandidates = showLikes ? [...PUBLIC, 'likes' as const] : PUBLIC;
  if (!authReady) return { ready: false, sections: [], fetch: visitorCandidates };
  const fetch = owner || showLikes ? [...PROFILE_SECTIONS] : PUBLIC;
  const visitorReady = settled(pages, visitorCandidates);
  const visitorSections = present(pages, visitorCandidates);
  if (owner && !asVisitor) {
    const sections = [...PROFILE_SECTIONS];
    const likesKnown = !pages.likes.loading || pages.likes.count > 0;
    const hasLikes = pages.likes.count > 0;
    let invite: ProfileInvite | undefined;
    if (!showLikes && visitorReady && likesKnown) {
      if (!visitorSections.length) invite = { kind: 'nothing', hasLikes };
      else if (hasLikes) invite = { kind: 'likes', hasLikes };
    }
    return { ready: true, sections, selected: pick(sections, requested), fetch, invite };
  }
  if (!visitorReady) return { ready: false, sections: [], fetch };
  return { ready: true, sections: visitorSections, selected: pick(visitorSections, requested), fetch };
}

/** the first page of a section counted the way a visitor would see it */
export function sectionPage<T>(view: { data: T[]; loading: boolean; error?: string }, visible: (item: T) => boolean = () => true): SectionPage {
  return { count: view.data.filter(visible).length, loading: view.loading, error: !!view.error && !view.data.length };
}
