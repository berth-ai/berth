export type Mode = "normal" | "setup" | "recovery" | "";

export interface Session {
  user: string | null;
  mode: Mode;
}

export interface ServiceStatus {
  name: string;
  state: string;
  pid: number;
  started_at: string | null;
  restarts: number;
  log: string[] | null;
}

export interface LockSource {
  origin: string;
  repo?: string;
  ref?: string;
  commit?: string;
  fetched_at: string;
}

export interface AgentVersion {
  hash: string;
  source: LockSource;
  packages: Record<string, string> | null;
  installed_at: string;
}

export type Track = "agents" | "tools" | "orca";
export type Bump = "major" | "minor" | "patch";

/** Pin is one entity the image pins: an agent CLI, an MCP server, a base
 * tool or Orca, with its version in the image, what runs, and after a check the
 * newest version upstream. */
export interface Pin {
  name: string;
  track: Track;
  kind: string;
  title: string;
  image: string;
  current: string;
  latest?: string;
  update?: Bump;
  error?: string;
}

/** UpdateCheck is the last look upstream. updates counts minor and patch
 * updates, majors the rest; update_available is null when it failed. */
export interface UpdateCheck {
  checked_at: string;
  pins: Pin[] | null;
  updates: number;
  majors: number;
  update_available: boolean | null;
  error?: string;
}

export interface AgentsReport {
  current: AgentVersion | null;
  previous: AgentVersion | null;
  versions: AgentVersion[] | null;
  follow_image: boolean;
  // An older broker omits these.
  pins?: Pin[] | null;
  tools?: { current: AgentVersion | null; previous: AgentVersion | null } | null;
  /** Orca's installed versions; absent in an image without Orca. */
  orca?: { current: AgentVersion | null; previous: AgentVersion | null } | null;
  build: { version?: string; commit?: string; arch?: string } | null;
  warnings: string[] | null;
}

export interface PackageKey {
  name: string;
  set: boolean;
}

export interface AgentPackage {
  package: string;
  name: string;
  kind: string;
  version: string;
  enabled: boolean;
  bins: string[] | null;
  keys: PackageKey[] | null;
  mcp_id?: string;
  skills_dir?: string;
  skills_via?: string[];
  skills_project?: string;
  mcp_project?: string;
  mcp_trust?: boolean;
  /** The agent's subagent definitions: their format, its folders for them,
   * the agents whose folder it reads too, and copies instead of links. */
  subagents_format?: string;
  subagents_dir?: string;
  subagents_via?: string[];
  subagents_project?: string;
  subagents_copy?: boolean;
  /** instructions is the agent's instruction file at a workspace's root. */
  instructions?: string;
  icon?: string;
  // An older broker omits these.
  origin?: "locked" | "added";
  previous?: string;
  error?: string;
}

export type McpAuth = "none" | "bearer" | "oauth";

export interface McpServer {
  url: string;
  auth: McpAuth;
  enabled: boolean;
}

/** Found is one SKILL.md, or one subagent definition, of a source's last
 * scan; an error row cannot be attached. */
export interface Found {
  path: string;
  description?: string;
  /** A definition's keys that run code or widen permissions. */
  risky?: string[];
  error?: string;
  /** A well-known source's skill: the artifact Berth downloads, its digest and type. */
  url?: string;
  digest?: string;
  type?: "skill-md" | "archive";
}

/** SkillMode is how a workspace gets a skill: linked and hidden from git, or copied in. */
export type SkillMode = "link" | "vendor";

/** Attachment gives a found skill to agents: null (or, from the devserver,
 * absent) is every agent including ones added later, [] is none; workspaces
 * get it linked or vendored. */
export interface Attachment {
  enabled: boolean;
  agents?: string[] | null;
  workspaces?: Record<string, SkillMode> | null;
}

/** Source is a repository folder at a ref, pinned to a commit; or, with
 * kind "well-known", a website's skills index (repo is the index URL, ref
 * and path are empty, commit is the index digest). */
export interface Source {
  kind?: "well-known";
  repo: string;
  ref: string;
  path: string;
  // Set only in a subagents source: the definition format, such as claude-md.
  format?: string;
  commit: string;
  found: Record<string, Found> | null;
  attached: Record<string, Attachment> | null;
}

/** DiffRow is one skill a preview reports; a moved row's from is its old path. */
export interface DiffRow {
  name: string;
  path: string;
  from?: string;
  description?: string;
  risky?: string[];
  error?: string;
  attached: boolean;
}

/** SourceDiff is skills.sources.preview's answer for an existing source. */
export interface SourceDiff {
  id: string;
  ref: string;
  from: string;
  commit: string;
  changed: boolean;
  added: DiffRow[];
  removed: DiffRow[];
  moved: DiffRow[];
  described: DiffRow[];
}

/** SourceCheck is one source in skills.sources.check's answer: its
 * preview at its ref, or why the scan failed. */
export interface SourceCheck extends SourceDiff {
  error?: JobError;
}

/** BulkUpdateResult is what skills.sources.update_all answers. */
export interface BulkUpdateResult {
  updated?: { id: string; from: string; commit: string; missing: string[] }[];
  unchanged?: string[];
  failed?: { id: string; code: string; message: string }[];
  changed?: boolean;
  revision?: number;
  error?: JobError;
}

/** NewSourceScan is skills.sources.preview's answer for a repository not added yet. */
export interface NewSourceScan {
  commit: string;
  /** Where a website's index was found. */
  index?: string;
  found: Record<string, Found>;
  id: string;
  exists: string;
}

/** LockSkill is one skill of a workspace's skills-lock.json (written by the
 * npx skills CLI): the source Berth would add for it (repo empty, with a
 * reason, when it cannot), what .agents/skills holds, and the Berth source
 * that already gives it to the workspace. */
export interface LockSkill {
  name: string;
  source: string;
  source_type: string;
  kind?: "well-known";
  repo?: string;
  ref?: string;
  commit?: string;
  folder: string;
  installed: "absent" | "match" | "differs" | "unverified";
  reason?: string;
  provider?: string;
}

/** SkillsLock is workspaces.skills_lock's answer; found is false without a lock file. */
export interface SkillsLock {
  found: boolean;
  version?: number;
  skills: LockSkill[];
}

/** LockAddResult is what workspaces.skills_lock.add answers. */
export interface LockAddResult {
  added?: { name: string; source: string }[];
  sources?: string[];
  skipped?: { name: string; reason: string }[];
  changed?: boolean;
  error?: JobError;
}

/** SourceResult is what skills.sources.add and skills.sources.update answer. */
export interface SourceResult {
  id?: string;
  commit?: string;
  changed?: boolean;
  revision?: number;
  attached?: string[];
  skipped?: string[];
  /** Definitions attach_all held back because they set risky keys. */
  held?: string[];
  missing?: string[];
}

/** WorkspaceSkill is one skill Berth placed in a workspace (wsstate.Skill). */
export interface WorkspaceSkill {
  name: string;
  mode: SkillMode;
  links?: string[] | null;
  dir?: string;
  edited?: boolean;
}

/** WorkspaceSubagent is one definition Berth placed in a workspace
 * (wsstate.Subagent): its files by path, each "link:<target>" or
 * "sha256:<hex>". */
export interface WorkspaceSubagent {
  name: string;
  mode: SkillMode;
  files?: Record<string, string> | null;
  edited?: boolean;
}

/** WorkspaceMcpFile is Berth's part of one project MCP file. */
export interface WorkspaceMcpFile {
  style: string;
  key?: string;
  ids: string[] | null;
  created?: boolean;
  tracked?: boolean;
}

/** WorkspaceReport is what Berth recorded writing into a workspace
 * (workspaces.report): entries keyed "<source>/<name>", files by path. */
export interface WorkspaceReport {
  skills: {
    path?: string;
    entries?: Record<string, WorkspaceSkill> | null;
    skipped?: Record<string, string> | null;
    error?: string;
  };
  // An older broker omits it.
  subagents?: {
    path?: string;
    entries?: Record<string, WorkspaceSubagent> | null;
    skipped?: Record<string, string> | null;
    error?: string;
  };
  mcp: {
    path?: string;
    files?: Record<string, WorkspaceMcpFile> | null;
    trust?: boolean;
    skipped?: Record<string, string> | null;
    error?: string;
  };
  instructions?: {
    path?: string;
    links?: string[] | null;
    skipped?: Record<string, string> | null;
    error?: string;
  };
}

/** InstructionFile is one instruction file as workspaces.instructions.read reports it. */
export interface InstructionFile {
  file: string;
  state: "file" | "missing" | "symlink" | "other";
  target?: string;
  /** owned: Berth made the link, because the workspace shares AGENTS.md. */
  owned?: boolean;
  content: string;
  sha256: string;
  size: number;
  editable: boolean;
  reason?: string;
  tracked: boolean;
}

export interface WorkspaceEnvVar {
  value: string;
  secret: boolean;
}

export interface Workspace {
  path: string;
  repo: string;
  env?: Record<string, WorkspaceEnvVar> | null;
  instructions?: { shared: boolean };
}

/** WorkspaceState is one workspace as workspaces.status reports it. */
export interface WorkspaceState {
  exists: boolean;
  writable: boolean;
  git: boolean;
  /** branch is empty on a detached HEAD. */
  branch: string;
  head: string;
  /** dirty counts changed paths; -1 means not known. */
  dirty: number;
  session: boolean;
  windows: string[] | null;
  unknown: boolean;
}

/** Candidate is a folder in /workspaces that can be adopted. */
export interface Candidate {
  path: string;
  git: boolean;
}

export interface HostInfo {
  bind_address: string;
  panel_port: string;
  // An older broker omits it.
  orca_port?: string;
  puid: string;
  pgid: string;
  workspaces_dir: string;
}

export interface Status {
  mode: Mode;
  config_error?: string;
  revision: number;
  services: ServiceStatus[] | null;
  agents: AgentsReport | null;
  agents_error?: string;
  packages: AgentPackage[] | null;
  check: UpdateCheck | null;
  host: HostInfo | null;
}

export interface Config {
  schema: number;
  revision: number;
  frontends: {
    terminal: { enabled: boolean };
    ide: { enabled: boolean };
    // An older broker omits it.
    orca?: { enabled: boolean; pairing_address: string };
  };
  agents: {
    disabled: string[] | null;
    // An older broker omits it.
    added?: string[] | null;
    keep: number | null;
    boot_timeout: number | null;
    mcp_timeout: number | null;
  };
  runtime: { tz: string };
  // An older broker omits it.
  mcp?: {
    servers: Record<string, McpServer> | null;
    available: Record<string, string[]> | null;
    workspaces?: Record<string, string[]> | null;
  };
  // An older broker omits it.
  skills?: { sources?: Record<string, Source> | null } | null;
  // An older broker omits it.
  subagents?: { sources?: Record<string, Source> | null } | null;
  // An older broker omits it.
  workspaces?: Record<string, Workspace> | null;
}

export interface ConfigView {
  config: Config;
  mode: Mode;
  secrets?: Record<string, { set: boolean }>;
}

export interface Changes {
  started: string[] | null;
  restarted: string[] | null;
  stopped: string[] | null;
}

export interface ApplyResult {
  config: Config;
  changes: Changes | null;
}

export interface JobError {
  code: string;
  message?: string;
  step?: string;
  left?: string[];
}

export interface Device {
  code: string;
  url: string;
}

export interface Job {
  id: number;
  verb: string;
  group: string;
  args: string[] | null;
  state: string;
  started_at: string;
  finished_at: string | null;
  exit_code: number | null;
  result: {
    error?: JobError & { field?: string };
    changed?: boolean;
    commit?: string;
    id?: string;
    path?: string;
    writable?: boolean;
    git?: boolean;
    deleted?: boolean;
  } | null;
  log?: string;
  log_truncated: boolean;
  device?: Device;
  login?: LoginState;
}

export interface LoginState {
  agent: string;
  method: string;
  flow: string;
  url: string;
  code: string;
  waiting: boolean;
  inputs: number;
  signed_in: boolean;
  account: string;
  failed: string;
}

export interface LoginMethodStatus {
  id: string;
  label: string;
  flow: string;
  signed_in: boolean;
  account: string;
  error: string;
}

export interface LoginStatus {
  agents: Record<string, { name: string; methods: LoginMethodStatus[] | null }> | null;
}

/** UsageTokens counts tokens by kind; cache reads are input served from
 * the prompt cache, cache writes input stored in it. */
export interface UsageTokens {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

export interface UsagePeriod extends UsageTokens {
  total: number;
  messages: number;
  sessions: number;
}

export interface UsageModel extends UsageTokens {
  model: string;
  total: number;
  messages: number;
}

/** AgentUsage is one agent in agents.usage, read from its own session files. */
export interface AgentUsage {
  name: string;
  /** tracked is false when Berth cannot read this agent's usage. */
  tracked: boolean;
  today: UsagePeriod;
  week: UsagePeriod;
  /** days runs oldest first, one entry per calendar day. */
  days: { date: string; total: number }[] | null;
  models: UsageModel[] | null;
  last_active: string | null;
  error: string;
}

export interface UsageReport {
  schema: number;
  since: string;
  agents: Record<string, AgentUsage> | null;
}

export interface Tool {
  name: string;
  version: string;
}

export interface Preset {
  id: string;
  name: string;
  description: string;
  tools: Record<string, string>;
  state: string;
}

export interface ToolsList {
  base: Tool[];
  user: Tool[];
  presets: Preset[];
  warnings: string[] | null;
}

export interface Forge {
  host: string;
  signed_in: boolean;
  user: string;
  /** tea's servers; gh and glab sign in to one host and omit it. */
  logins?: ForgeLogin[];
}

/** ForgeLogin is one Gitea or Forgejo server tea is signed in to. */
export interface ForgeLogin {
  name: string;
  url: string;
  user: string;
  default: boolean;
}

/** HostIdentity is the git identity for the remotes on one code host. */
export interface HostIdentity {
  host: string;
  name: string;
  email: string;
}

export interface ForgeStatus {
  git: { name: string; email: string };
  /** Identities that replace git for the remotes on one host, by host. */
  identities: HostIdentity[];
  forges: Record<string, Forge>;
}

/** RegistryAgent is one agent the image's registry lets a user add. */
export interface RegistryAgent {
  id: string;
  package: string;
  name: string;
  description: string;
  version: string;
  icon?: string;
  keys: string[] | null;
  login: string[] | null;
  added: boolean;
  installed_version?: string;
  error?: string;
}

/** OrcaPair is orca.pair's answer: a link for one Orca app and its QR
 * modules, row by row, "1" for dark. */
export interface OrcaPair {
  url: string;
  scope: "desktop" | "mobile";
  address: string;
  warning?: string;
  qr: string[];
}

/** OrcaProject is one workspace as Orca sees it, from orca.status. error
 * is why the last sync could not add a folder Orca does not have. */
export interface OrcaProject {
  path: string;
  in_orca: boolean;
  error?: string;
}

/** OrcaStatus is orca.status: each workspace by id, when the last sync
 * ended (null before the first) and whether one runs. */
export interface OrcaStatus {
  workspaces: Record<string, OrcaProject>;
  synced_at: string | null;
  syncing: boolean;
}

/** OrcaDevice is one Orca app paired with this Berth, from orca.devices.
 * last_seen_at is null until the app first connects. */
export interface OrcaDevice {
  id: string;
  name: string;
  scope: "desktop" | "mobile";
  paired_at: string | null;
  last_seen_at: string | null;
}
