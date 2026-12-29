/**
 * The shared, network-independent data model of AUTEVICO Mediaverse Feeds.
 * Every adapter (AT Protocol, Mastodon API and relatives, RSS) translates its
 * data into these types, so the interface only ever deals with one model.
 */

export type Protocol = 'atproto' | 'activitypub' | 'nostr' | 'rss';

/** Server software of an ActivityPub instance (detected via NodeInfo). */
export type FediSoftware =
  | 'mastodon'
  | 'pixelfed'
  | 'pleroma'
  | 'akkoma'
  | 'gotosocial'
  | 'friendica'
  | 'sharkey'
  | 'iceshrimp'
  | 'hometown'
  | 'glitch'
  // own APIs (not Mastodon-compatible)
  | 'misskey'
  | 'lemmy'
  | 'piefed'
  | 'peertube'
  | 'other';

/** AT Protocol services */
export type AtprotoSoftware = 'bluesky' | 'spark' | 'skylight';

export interface AtprotoCredentials {
  service: string; // PDS URL
  session: {
    did: string;
    handle: string;
    accessJwt: string;
    refreshJwt: string;
    email?: string;
    emailConfirmed?: boolean;
    active: boolean;
    status?: string;
  };
}

export interface ActivityPubCredentials {
  instance: string; // https://example.social
  accessToken: string;
  clientId?: string;
  clientSecret?: string;
  /** PeerTube: token refresh */
  refreshToken?: string;
  expiresAt?: number;
}

/** Nostr: keys and relays. There is no server; posts are signed locally. */
export interface NostrCredentials {
  /** Public key (hex) */
  pubkey: string;
  /** Secret key (hex); missing for read-only accounts and remote-signer accounts */
  secretKey?: string;
  /**
   * Remote signer (NIP-46, "bunker"): the secret key stays in the signer app
   * and the app asks it to sign and encrypt. `clientSecretKey` (hex) is the
   * app's own key for talking to the signer, not the user's key.
   */
  bunker?: { pubkey: string; relays: string[]; clientSecretKey: string };
  /** Relays to read from and publish to (wss://…) */
  relays: string[];
  /** Blossom server for media uploads */
  mediaServer?: string;
}

export interface Account {
  id: string; // local ID
  protocol: 'atproto' | 'activitypub' | 'nostr';
  software: AtprotoSoftware | FediSoftware | 'nostr';
  /** Short server name for display (e.g. bsky.social, mastodon.social) */
  server: string;
  userId: string; // DID, Mastodon account ID or Nostr public key (hex)
  handle: string; // without leading @; Fediverse handles include @instance
  displayName: string;
  avatar?: string;
  /** Accent colour marking the account in the combined feed */
  color: string;
  addedAt: string;
  atproto?: AtprotoCredentials;
  activitypub?: ActivityPubCredentials;
  nostr?: NostrCredentials;
  /** Instance limits (characters, media) */
  limits?: ComposeLimits;
}

export interface ComposeLimits {
  maxChars: number;
  maxMedia: number;
  maxPollOptions?: number;
  maxPollOptionChars?: number;
  charsPerUrl?: number;
  supportsQuotes?: boolean;
  supportsTranslation?: boolean;
  supportsEdit?: boolean;
  supportedMimeTypes?: string[];
  /** Mastodon: API version (api_versions.mastodon) – 10 = collections, 12 = Mastodon 5.0 */
  apiVersion?: number;
  /** Mastodon 4.6+: limits for the profile */
  profileLimits?: { maxDisplayName?: number; maxNote?: number; maxFields?: number; fieldName?: number; fieldValue?: number; maxImageDescription?: number };
  /** Mastodon 4.6+: limits for collections */
  collectionLimits?: { maxItems?: number; maxName?: number; maxDescription?: number };
  /** Mastodon 5.0: creating an account via OAuth (prompt=create) is possible */
  oauthSignup?: boolean;
}

export interface RssFeed {
  id: string;
  url: string;
  title: string;
  siteUrl?: string;
  description?: string;
  icon?: string;
  color: string;
  addedAt: string;
  /** RSS account the feed belongs to */
  accountId?: string;
}

/** User-named "account" that groups RSS feeds (e.g. News, Sports) */
export interface RssAccount {
  id: string;
  name: string;
  color: string;
  addedAt: string;
  /** Order: by the entries' date (default) or by the time they were received */
  sortBy?: 'date' | 'received';
  /** Bring substantially revised articles back to the top (default: yes) */
  reportRevisions?: boolean;
}

export interface UAuthor {
  id: string; // DID / account ID / feed ID
  handle: string;
  displayName: string;
  avatar?: string;
  url?: string;
  bot?: boolean;
  /** Emojis for Mastodon display names */
  emojis?: UEmoji[];
  /** Bluesky: verified account or trusted verifier (blue check mark) */
  verified?: 'verified' | 'verifier';
}

export interface UEmoji {
  shortcode: string;
  url: string;
}

export type UMediaType = 'image' | 'video' | 'gifv' | 'audio' | 'unknown';

export interface UMedia {
  /** Server ID (Mastodon: kept when editing) */
  id?: string;
  type: UMediaType;
  url: string;
  previewUrl?: string;
  alt?: string;
  width?: number;
  height?: number;
  /** HLS playlist (Bluesky videos) */
  hls?: boolean;
  blurhash?: string;
  durationSec?: number;
  mime?: string;
  /** Subtitles (WebVTT), e.g. PeerTube captions */
  captions?: { lang: string; label: string; url: string }[];
  /**
   * Watch progress is reported to the server while playing (PeerTube: views,
   * watch history and resume position). `startAt` is where the user stopped.
   */
  watch?: { sourceId: string; videoId: string; startAt?: number };
}

export interface ULinkCard {
  url: string;
  title?: string;
  description?: string;
  image?: string;
  providerName?: string;
  /** Embedded player (YouTube, Vimeo, PeerTube …) */
  embedUrl?: string;
  /** GIF/image link that can be shown directly (e.g. Tenor) */
  directMedia?: UMedia;
}

export interface UPollOption {
  title: string;
  votes: number | null;
}

export interface UPoll {
  id: string;
  options: UPollOption[];
  multiple: boolean;
  expiresAt?: string;
  expired: boolean;
  votesCount: number;
  votersCount?: number;
  voted?: boolean;
  ownVotes?: number[];
}

/** Rich-text segments: one representation for facets (Bluesky) and HTML (Mastodon/RSS) */
export type RichSegment =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; href: string }
  | { kind: 'mention'; text: string; actor: string }
  | { kind: 'tag'; text: string; tag: string };

export interface UContent {
  /** For Bluesky: segments built from facets */
  segments?: RichSegment[];
  /** For Mastodon/RSS: sanitised HTML */
  html?: string;
  /** Plain text (search, translation, accessibility) */
  text: string;
  emojis?: UEmoji[];
  /** Mentions, to resolve HTML links to profiles (Mastodon) */
  mentions?: { url: string; id: string; acct: string }[];
  /** Hashtags (Mastodon) */
  tags?: { name: string; url: string }[];
}

export type Visibility = 'public' | 'unlisted' | 'private' | 'direct';

export interface UPost {
  /** Unique key within the app: `${sourceId}|${id}` */
  key: string;
  sourceId: string; // account ID or RSS feed ID
  protocol: Protocol;
  id: string; // AT URI, status ID or item GUID
  cid?: string; // AT Protocol CID
  /** Canonical URI for de-duplicating across accounts */
  canonical: string;
  url?: string; // web link
  author: UAuthor;
  createdAt: string;
  /** Sort time (for reposts: the time of the repost) */
  sortAt: string;
  editedAt?: string;
  /** RSS: time of the most recently detected substantial revision */
  revisedAt?: string;
  title?: string; // RSS article
  content: UContent;
  contentWarning?: string;
  sensitive?: boolean;
  labels?: string[];
  media: UMedia[];
  card?: ULinkCard;
  quote?: UPost | { unavailable: true; reason: string };
  poll?: UPoll;
  repostedBy?: UAuthor;
  replyTo?: { id?: string; handle?: string; authorId?: string };
  /** Post that was replied to – if the network delivers it right away (Bluesky, Spark, Misskey) */
  parent?: UPost | { unavailable: true; reason: string };
  /** Start of the thread, if it is not also the direct parent (Bluesky, Spark) */
  root?: UPost | { unavailable: true; reason: string };
  replyRoot?: { id: string; cid?: string };
  isReply: boolean;
  pinned?: boolean;
  visibility?: Visibility;
  language?: string;
  counts: { replies: number; reposts: number; likes: number; quotes?: number; dislikes?: number; views?: number };
  /** Lemmy/PieFed: community the post appeared in */
  community?: { id: string; name: string; title: string; icon?: string };
  /** Actions not possible for this post (e.g. liking PeerTube comments) */
  disabledActions?: ('like' | 'repost' | 'bookmark' | 'reply' | 'quote' | 'edit')[];
  viewer: {
    liked?: boolean;
    /** Lemmy/PeerTube: negative vote */
    disliked?: boolean;
    likeRef?: string;
    reposted?: boolean;
    repostRef?: string;
    bookmarked?: boolean;
    muted?: boolean;
    pinned?: boolean;
    threadMuted?: boolean;
    replyDisabled?: boolean;
  };
  /** Bluesky: who may reply */
  threadgate?: string;
  /** Mastodon: client application */
  application?: string;
  /** The user's own posts (editing/deleting allowed) */
  isOwn?: boolean;
  /** Additional feed contexts, e.g. "Pinned" */
  reason?: string;
  /** Hidden because of a muted word or a labeler's label (the reason) */
  hideReason?: string;
  /** Bluesky: reply hidden by the thread's author */
  hiddenByAuthor?: boolean;
  /** Mastodon 4.6+: collections linked in the text */
  collections?: UCollection[];
  /** Lemmy/PieFed: moderation state */
  moderation?: { removed?: boolean; locked?: boolean; featured?: boolean };
  /** Ongoing livestream (e.g. Stream.place) */
  live?: boolean;
  /** Bluesky/Skylight: origin in a custom feed – for "show more/less like this" */
  feedFeedback?: { feed: string; context?: string; reqId?: string };
}

export interface UProfile {
  id: string;
  sourceId: string;
  handle: string;
  displayName: string;
  avatar?: string;
  banner?: string;
  description: UContent;
  url?: string;
  fields?: { name: string; value: string; verifiedAt?: string }[];
  followersCount?: number;
  followingCount?: number;
  postsCount?: number;
  createdAt?: string;
  bot?: boolean;
  locked?: boolean;
  emojis?: UEmoji[];
  labels?: string[];
  isSelf: boolean;
  relationship?: URelationship;
  pinnedPostId?: string;
  /** Bluesky: verified account or trusted verifier */
  verified?: 'verified' | 'verifier';
  /** Mastodon 4.6+: descriptions (alt text) of avatar and header image */
  avatarAlt?: string;
  bannerAlt?: string;
  /** Mastodon 4.7+: the handle could not be confirmed (only unique on this server) */
  invalidHandle?: boolean;
  /** Mastodon 4.6+: may the user's account add this person to a collection? */
  featureApproval?: 'automatic' | 'manual' | 'denied';
}

/** Mastodon 4.6+: collection – a set of recommended accounts */
export interface UCollection {
  id: string;
  sourceId: string;
  accountId: string;
  name: string;
  description?: string;
  language?: string;
  sensitive: boolean;
  /** visible on the profile (otherwise only via its link) */
  discoverable: boolean;
  tag?: string;
  url?: string;
  uri: string;
  local: boolean;
  itemCount: number;
  items: { id: string; accountId?: string; state: 'pending' | 'accepted' | 'rejected' | 'revoked' }[];
  createdAt: string;
  updatedAt?: string;
}

/** Editable profile fields (Mastodon /api/v1/profile) */
export interface UProfileDetails {
  displayName: string;
  note: string;
  fields: { name: string; value: string }[];
  avatar?: string;
  avatarAlt?: string;
  banner?: string;
  bannerAlt?: string;
  locked: boolean;
  bot: boolean;
  discoverable: boolean;
  indexable: boolean;
  hideCollections: boolean;
}

export interface URelationship {
  following: boolean;
  followRef?: string; // Bluesky follow URI
  followedBy: boolean;
  requested?: boolean;
  muting: boolean;
  blocking: boolean;
  blockRef?: string;
  blockedBy?: boolean;
  notifying?: boolean;
  showingReposts?: boolean;
  note?: string;
}

export type UNotificationType =
  | 'like'
  | 'repost'
  | 'reply'
  | 'mention'
  | 'quote'
  | 'follow'
  | 'follow_request'
  | 'poll'
  | 'update'
  | 'status'
  | 'starterpack'
  | 'verified'
  | 'collection'
  | 'other';

export interface UNotification {
  key: string;
  sourceId: string;
  id: string;
  type: UNotificationType;
  actors: UAuthor[];
  createdAt: string;
  post?: UPost; // the reply/mention/quote itself
  subject?: UPost; // the user's own post that was liked/shared
  isRead?: boolean;
  /** Mastodon follow_request: account ID */
  requestAccountId?: string;
  /** Mastodon 4.6+: the collection concerned (added_to_collection, collection_update) */
  collection?: UCollection;
  collectionEvent?: 'added' | 'updated';
  /** Bluesky: starter pack through which someone joined */
  starterPackUri?: string;
  /** Mastodon 4.6+: fallback text for notification types the app does not know (yet) */
  fallback?: { title: string; summary?: string; details?: string };
}

export interface Page<T> {
  items: T[];
  cursor?: string;
}

export interface UThread {
  focus: UPost;
  ancestors: UPost[];
  replies: UThreadNode[];
}

export interface UThreadNode {
  post: UPost;
  replies: UThreadNode[];
}

/** A feed within an account that can be subscribed to */
export interface FeedDescriptor {
  id: string; // e.g. "home", "local", "list:123", "at://…/app.bsky.feed.generator/…"
  name: string;
  kind:
    | 'home'
    | 'local'
    | 'federated'
    | 'list'
    | 'generator'
    | 'hashtag'
    | 'bookmarks'
    | 'likes'
    | 'trending'
    | 'discover'
    | 'author'
    | 'rss';
  description?: string;
  avatar?: string;
  pinned?: boolean;
  uri?: string;
}

export interface UList {
  id: string;
  name: string;
  description?: string;
  avatar?: string;
  memberCount?: number;
  purpose?: 'curate' | 'moderation' | 'reference' | 'playlist';
  repliesPolicy?: string;
  exclusive?: boolean;
}

export interface UFeedGenerator {
  uri: string;
  name: string;
  description?: string;
  avatar?: string;
  creator: string;
  likeCount?: number;
  saved?: boolean;
  pinned?: boolean;
}

export interface UTrend {
  kind: 'tag' | 'link' | 'topic';
  name: string;
  url?: string;
  description?: string;
  image?: string;
  uses?: number;
  accounts?: number;
  history?: number[];
  feedUri?: string;
}

export interface UConversation {
  id: string;
  sourceId: string;
  members: UAuthor[];
  lastMessage?: { text: string; createdAt: string; fromSelf: boolean };
  unread: number;
  muted?: boolean;
  status?: 'accepted' | 'request';
}

export interface UMessage {
  id: string;
  convoId: string;
  sender: UAuthor;
  fromSelf: boolean;
  text: string;
  segments?: RichSegment[];
  html?: string;
  createdAt: string;
  embed?: UPost;
  media?: UMedia[];
  reactions?: { value: string; fromSelf: boolean }[];
  deleted?: boolean;
}

export interface ComposeMedia {
  file: File;
  alt: string;
  previewUrl: string;
  type: 'image' | 'video' | 'audio' | 'gif';
  width?: number;
  height?: number;
}

export interface ComposeDraft {
  text: string;
  media: ComposeMedia[];
  contentWarning?: string;
  sensitive?: boolean;
  /** Bluesky self-labels */
  selfLabels?: string[];
  visibility?: Visibility;
  language?: string;
  poll?: { options: string[]; expiresIn: number; multiple: boolean; hideTotals?: boolean };
  replyTo?: UPost;
  quote?: UPost;
  /** Bluesky threadgate: 'everybody' | 'nobody' | list of 'mention', 'following', 'followers', 'list:<uri>' */
  threadgate?: string[];
  /** Bluesky: disable quoting */
  disableQuotes?: boolean;
  /** Mastodon: who may quote */
  quotePolicy?: 'public' | 'followers' | 'nobody';
  linkCard?: ULinkCard;
  scheduledAt?: string;
  /** Title (Lemmy post, PeerTube video) */
  title?: string;
  /** Lemmy/PieFed: community ID per account */
  communities?: Record<string, string>;
  /** Edit a post (Mastodon) */
  editOf?: UPost;
}

export interface SearchResults {
  posts: UPost[];
  profiles: UProfile[];
  tags: UTrend[];
  feeds?: UFeedGenerator[];
  cursor?: string;
}

export type ReportReason = 'spam' | 'violation' | 'misleading' | 'sexual' | 'rude' | 'other';

/** Report for moderators to handle (Lemmy, PieFed) */
export interface UReport {
  id: string;
  kind: 'post' | 'comment';
  reason: string;
  createdAt: string;
  resolved: boolean;
  reporter: UAuthor;
  post: UPost;
  community?: string;
}

/** Bluesky: muted word */
export interface UMutedWord {
  id?: string;
  value: string;
  /** "content" = text and hashtags, "tag" = hashtags only */
  targets: ('content' | 'tag')[];
  /** Do not hide posts of people the user follows */
  excludeFollowing?: boolean;
  expiresAt?: string;
}

/** Mastodon: filter (API v2) */
export interface UFilter {
  id?: string;
  title: string;
  keywords: { id?: string; keyword: string; wholeWord: boolean; destroy?: boolean }[];
  context: ('home' | 'notifications' | 'public' | 'thread' | 'account')[];
  action: 'warn' | 'hide' | 'blur';
  expiresAt?: string;
  /** Seconds from now; only when saving */
  expiresIn?: number | null;
}

/** Bluesky: labeler (moderation service) */
export interface ULabeler {
  did: string;
  handle: string;
  name: string;
  description?: string;
  avatar?: string;
  likeCount?: number;
  subscribed: boolean;
  labels: { identifier: string; name: string; description?: string; setting: 'ignore' | 'warn' | 'hide'; adult?: boolean }[];
}

/** Bluesky: starter pack – recommended accounts (and feeds) to follow together */
export interface UStarterPack {
  uri: string;
  sourceId: string;
  name: string;
  description?: string;
  creator: UAuthor;
  listUri: string;
  memberCount: number;
  joinedAllTime?: number;
  feeds: UFeedGenerator[];
  /** Sample members (overview) or all members (detail view) */
  members: UProfile[];
  createdAt?: string;
  url?: string;
}

/** Bluesky: who may reply and quote – can be changed afterwards */
export interface UInteractionSettings {
  /** null = everybody; [] = nobody; otherwise the allowed groups: mention, following, followers, list:<uri> */
  replies: string[] | null;
  quotesDisabled: boolean;
}

/** Mastodon: scheduled post */
export interface UScheduledPost {
  id: string;
  sourceId: string;
  scheduledAt: string;
  text: string;
  spoiler?: string;
  visibility?: string;
  mediaCount: number;
  pollOptions?: string[];
}

/** Mastodon 4.3+: notification request (filtered notifications of one person) */
export interface UNotificationRequest {
  id: string;
  sourceId: string;
  account: UProfile;
  count: number;
  lastPost?: UPost;
  updatedAt: string;
}

/** Mastodon 4.3+: policy for notifications from certain groups of people */
export type NotificationPolicyValue = 'accept' | 'filter' | 'drop';
export interface UNotificationPolicy {
  notFollowing: NotificationPolicyValue;
  notFollowers: NotificationPolicyValue;
  newAccounts: NotificationPolicyValue;
  privateMentions: NotificationPolicyValue;
  limitedAccounts: NotificationPolicyValue;
  pendingRequests?: number;
}

// ---------------- Pixelfed: stories and collections ----------------

export interface UStoryItem {
  id: string;
  type: 'photo' | 'video';
  src: string;
  /** Display duration in seconds */
  duration: number;
  seen: boolean;
  createdAt: string;
}

export interface UStoryGroup {
  /** Account ID of the person on the server */
  id: string;
  sourceId: string;
  handle: string;
  avatar?: string;
  isSelf: boolean;
  seen: boolean;
  url?: string;
  items: UStoryItem[];
}

export interface UPixelfedCollection {
  id: string;
  sourceId: string;
  /** Account ID of the owner */
  ownerId: string;
  title: string;
  description?: string;
  visibility: 'public' | 'private' | 'draft';
  thumb?: string;
  url?: string;
  updatedAt?: string;
  published: boolean;
  postCount?: number;
}
