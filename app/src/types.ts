import type { Block } from '@engine/blocks.ts';
export type { Block };

export type ModelInfo = {
  id: string;
  loaded?: boolean;
  thinking?: string;
  type?: string;
  /** false: makes images, video or speech; can't answer chat messages */
  chat?: boolean;
  edits?: boolean;
  contextWindow?: number;
  size?: number;
  params?: string;
  quant?: string;
  family?: string;
  tools?: boolean;
  vision?: boolean;
  owner?: string;
};

export type ConnStatus = { ok: boolean; error: string; checking: boolean; models: ModelInfo[]; baseUrl: string; checkedAt: number };
export type ProfileType = 'ollama' | 'tiiny' | 'openai';
export type ProfileSummary = { name: string; type: ProfileType; url: string; label: string; model: string; hasKey: boolean; cloud?: string };

export type Profile = {
  type: ProfileType;
  url: string;
  apiKey?: string;
  /** A cloud AI service (Claude, ChatGPT, Grok…) connected with your own key. */
  cloud?: string;
  /** When you agreed that the service's own rules apply. */
  cloudAgreed?: string;
  /** Seconds without a reply before giving up; empty means no limit. */
  idleTimeout?: number;
  model?: string;
  label?: string;
  contextWindow?: number;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  keepAlive?: string;
  thinking?: 'on' | 'off' | 'default';
  toolCallMode?: 'auto' | 'native' | 'prompt';
  vision?: boolean;
};

export type Attachment = { id: string; name: string; mime: string; size: number; kind: 'image' | 'text' | 'document' | 'binary'; chars?: number };

export type Node = {
  id: string;
  parent: string | null;
  role: 'user' | 'assistant';
  createdAt: number;
  content: string;
  attachments?: Attachment[];
  blocks?: Block[];
  model?: string;
  route?: string;
  auto?: boolean;
  /** user: the skill this message ran with /name. */
  skill?: string;
  error?: string;
  stopped?: boolean;
  interrupted?: boolean;
  usage?: { prompt: number; completion: number };
  ms?: number;
};

export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'yolo';

export type Conversation = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  starred?: boolean;
  projectId?: string | null;
  mode: 'chat' | 'project';
  build?: 'web' | 'mobile' | 'idea';
  folder?: string | null;
  profile?: string;
  model?: string;
  permissionMode?: PermissionMode;
  webSearch?: boolean;
  botId?: string | null;
  via?: 'schedule' | 'telegram';
  nodes: Record<string, Node>;
  current: string | null;
};

export type ConversationMeta = { id: string; title: string; createdAt: number; updatedAt: number; starred?: boolean; projectId?: string | null; categoryId?: string | null; mode: 'chat' | 'project'; build?: 'web' | 'mobile' | 'idea'; folder?: string | null; model?: string; permissionMode?: PermissionMode; botId?: string | null; via?: 'schedule' | 'telegram'; preview: string };

export type Knowledge = { id: string; name: string; size: number; chars: number; addedAt: number };
export type Project = { id: string; name: string; description: string; instructions: string; folder?: string | null; knowledge: Knowledge[]; createdAt: number; updatedAt: number; starred?: boolean; categoryId?: string | null };
export type BotFields = import('@engine/bots.ts').BotFields;
export type BotSchedule = import('@engine/bots.ts').Schedule & { running?: boolean };
export type Bot = Omit<import('@engine/bots.ts').Bot, 'schedules' | 'telegram'> & { schedules: BotSchedule[]; telegram?: { username: string; on: boolean; owner?: { id: number; name: string }; status: { state: 'off' | 'connecting' | 'waiting' | 'on' | 'error'; error?: string; link?: string; claim?: { id: number; name: string } } } };
export type Category = { id: string; name: string };

export type AdminRules = { settings?: boolean; installs?: boolean; erase?: boolean; noCloud?: boolean; noAutoApprove?: boolean; hide?: string[] };
export type ServerState = {
  version: string;
  /** the app's wording as changed in admin mode: its own words → the new ones */
  texts?: Record<string, string>;
  /** what an admin locked, switched off or hid (engine/admin.ts) */
  rules?: AdminRules;
  tourDone?: boolean;
  /** the version whose new things the tour has shown */
  tourNews?: string;
  dataDir: string;
  projectsDir: string;
  configFile: string;
  platform?: string;
  secretStore?: string;
  logFile?: string;
  home: string;
  /** the connection in use: at launch the Tiiny Pocket first, then the saved default */
  activeProfile: string;
  tiinyStart?: { status: 'idle' | 'looking' | 'using' | 'fallback' | 'found' | 'missing'; name?: string; using?: string; error?: string; needsKey?: boolean; late?: boolean; at: number };
  autoRoute?: boolean;
  tiinyAutoLoad?: boolean;
  autoValidate?: boolean;
  profiles: ProfileSummary[];
  conn: Record<string, ConnStatus>;
  conversations: ConversationMeta[];
  projects: Project[];
  bots?: Bot[];
  /** sidebar categories, in order */
  categories?: { projects: Category[]; chats: Category[] };
  active: { conv: string; node: string; status: string | null } | null;
  defaults: { permissionMode: PermissionMode; webSearch: string };
  /** notice: the Auto-approve notice's wording number; needsAgreement: chosen somewhere but not agreed as it reads now */
  autoApprove?: { notice: number; agreed: boolean; needsAgreement: boolean };
  /** running in Docker: the image to pull for updates, and the shared projects folder */
  docker?: { image: string; projects: string };
  /** model check results by "profile/model": can it work in Code mode? */
  modelChecks?: Record<string, { verdict: 'code' | 'limited' | 'chat'; passed: number; at: number }>;
  /** model checks running now */
  modelChecking?: string[];
};
