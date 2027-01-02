/**
 * plyr.fm's permission sets, built from the same scope parts a sign-in used to list one by one.
 *
 * A sign-in asks for `include:<set>?aud=<service>` and the account's host expands it into those
 * parts, so the grant checks in auth-config read the same thing either way. The published
 * lexicons in lexicons/permission-sets are written from here (`bun run lexicons`) and a test keeps them equal.
 */

type Permission = Record<string, string | boolean | string[]>;

export interface PermissionSetDoc {
	lexicon: 1;
	id: string;
	defs: { main: { type: 'permission-set'; title: string; detail: string; description: string; permissions: Permission[] } };
}

export interface PermissionSet {
	id: string;
	/** what a sign-in asks for */
	include: string;
	/** the parts a host expands `include` into */
	parts: string[];
	/** parts added after the set was first published, which sessions granted the older set don't hold */
	added: string[];
	doc: PermissionSetDoc;
}

interface SetSpec {
	id: string;
	title: string;
	detail: string;
	description: string;
	parts: readonly string[];
	/** parts of `parts` added after the set was first published */
	added?: readonly string[];
}

/** one granular scope part as a permission-set permission; rpc parts inherit the include's audience */
function permissionFor(part: string): { permission: Permission; aud?: string } {
	const colon = part.indexOf(':'), question = part.indexOf('?');
	const resource = part.slice(0, colon);
	const positional = decodeURIComponent(part.slice(colon + 1, question < 0 ? undefined : question));
	const params = new URLSearchParams(question < 0 ? '' : part.slice(question + 1));
	const all = (name: string) => params.getAll(name);
	if (resource === 'repo') {
		const permission: Permission = { type: 'permission', resource: 'repo', collection: [positional] };
		if (all('action').length) permission.action = all('action');
		return { permission };
	}
	if (resource === 'rpc') {
		if (params.get('aud') === '*') return { permission: { type: 'permission', resource: 'rpc', lxm: [positional], aud: '*' } };
		return { permission: { type: 'permission', resource: 'rpc', lxm: [positional], inheritAud: true }, aud: params.get('aud') ?? undefined };
	}
	if (resource === 'space') {
		const permission: Permission = { type: 'permission', resource: 'space', spaceType: positional };
		for (const name of ['authority', 'skey'] as const) if (params.has(name)) permission[name] = params.get(name)!;
		for (const name of ['collection', 'action', 'manage'] as const) if (all(name).length) permission[name] = all(name);
		return { permission };
	}
	throw new Error(`${part} can't go in a permission set`);
}

/** a set's permission as the scope part a host expands it into (zds writes these; the PDS reference matches by meaning) */
function partFor(permission: Permission, aud: string): string {
	const query = new URLSearchParams();
	if (permission.resource === 'repo') {
		for (const action of (permission.action as string[] | undefined) ?? []) query.append('action', action);
		return `repo:${(permission.collection as string[])[0]}${query.size ? `?${query}` : ''}`;
	}
	if (permission.resource === 'rpc') return `rpc:${(permission.lxm as string[])[0]}?aud=${permission.aud === '*' ? '*' : encodeURIComponent(aud)}`;
	for (const name of ['authority', 'skey'] as const) if (permission[name]) query.append(name, permission[name] as string);
	for (const name of ['collection', 'action', 'manage'] as const) for (const value of (permission[name] as string[] | undefined) ?? []) query.append(name, value);
	return `space:${permission.spaceType}?${query}`;
}

export function permissionSet(spec: SetSpec): PermissionSet {
	const built = spec.parts.map(permissionFor);
	const auds = [...new Set(built.flatMap(item => item.aud ? [item.aud] : []))];
	if (auds.length > 1) throw new Error(`${spec.id} calls ${auds.join(' and ')}; a set's methods share the one service its include names`);
	const aud = auds[0];
	const permissions = built.map(item => item.permission);
	return {
		id: spec.id,
		include: `include:${spec.id}${aud ? `?aud=${encodeURIComponent(aud)}` : ''}`,
		parts: permissions.map(permission => partFor(permission, aud ?? '')),
		added: (spec.added ?? []).map(part => {
			if (!spec.parts.includes(part)) throw new Error(`${part} is not a part of ${spec.id}`);
			return partFor(permissionFor(part).permission, aud ?? '');
		}),
		doc: {
			lexicon: 1,
			id: spec.id,
			defs: { main: { type: 'permission-set', title: spec.title, detail: spec.detail, description: spec.description, permissions } }
		}
	};
}
