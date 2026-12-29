import type {
  Account,
  ComposeDraft,
  FeedDescriptor,
  Page,
  ReportReason,
  SearchResults,
  UConversation,
  UFeedGenerator,
  UList,
  UMessage,
  UNotification,
  UPost,
  UProfile,
  UProfileDetails,
  UStarterPack,
  UInteractionSettings,
  UScheduledPost,
  UNotificationRequest,
  UNotificationPolicy,
  UAuthor,
  UCollection,
  UReport,
  UMutedWord,
  UFilter,
  ULabeler,
  UThread,
  UTrend, UStoryGroup, UPixelfedCollection } from './types';

export type AuthorFeedFilter = 'posts' | 'replies' | 'media' | 'likes' | 'pinned';

/** Filters a server can already apply when fetching (Mastodon 5.0: home timeline). */
export interface ServerFeedFilter {
  excludeReplies?: boolean;
  excludeReposts?: boolean;
}

export type SearchKind = 'top' | 'latest' | 'people' | 'tags' | 'feeds';

/**
 * Common interface for all social networks.
 * Functions a network does not support throw `NotSupportedError` and are
 * hidden in the interface through `features`.
 */
export interface NetworkClient {
  readonly account: Account;
  readonly features: ClientFeatures;

  // Feeds
  listFeeds(): Promise<FeedDescriptor[]>;
  getFeed(feedId: string, cursor?: string, filter?: ServerFeedFilter): Promise<Page<UPost>>;
  getAuthorFeed(actor: string, filter: AuthorFeedFilter, cursor?: string): Promise<Page<UPost>>;
  getHashtagFeed(tag: string, cursor?: string): Promise<Page<UPost>>;
  getThread(postId: string): Promise<UThread>;
  getPost(postId: string): Promise<UPost>;
  getLikedBy(postId: string, cursor?: string): Promise<Page<UProfile>>;
  getRepostedBy(postId: string, cursor?: string): Promise<Page<UProfile>>;
  getQuotes?(postId: string, cursor?: string): Promise<Page<UPost>>;

  // Interactions
  like(post: UPost): Promise<string | undefined>;
  /** Negative vote (Lemmy, PeerTube). */
  dislike?(post: UPost, on: boolean): Promise<void>;
  /** Nostr: Lightning invoice for a zap of `sats` to the post's author. */
  zap?(post: UPost, sats: number, comment?: string): Promise<string>;
  /** PeerTube: tells the server how far the user has watched (views, history, resume position). */
  reportWatching?(videoId: string, seconds: number, seek?: boolean): Promise<void>;
  /** PeerTube: the user's playlists that contain a video (list IDs). */
  getPlaylistsOf?(post: UPost): Promise<string[]>;
  /** PeerTube: adds a video to a playlist or removes it. */
  setInPlaylist?(listId: string, post: UPost, inList: boolean): Promise<void>;
  /** Communities (Lemmy) for the composer. */
  getCommunities?(query?: string): Promise<{ id: string; name: string; title: string; icon?: string }[]>;
  /** Feed sources that can be subscribed to (Lemmy communities). */
  getFeedInfo?(feedId: string): Promise<{ name: string; description?: string; avatar?: string; subscribed?: boolean } | undefined>;
  subscribeFeed?(feedId: string, subscribe: boolean): Promise<void>;
  unlike(post: UPost): Promise<void>;
  repost(post: UPost): Promise<string | undefined>;
  unrepost(post: UPost): Promise<void>;
  bookmark(post: UPost): Promise<void>;
  unbookmark(post: UPost): Promise<void>;
  deletePost(post: UPost): Promise<void>;
  pinPost?(post: UPost, pin: boolean): Promise<void>;
  muteThread?(post: UPost, mute: boolean): Promise<void>;
  translate?(post: UPost, lang: string): Promise<{ html: string; detected?: string }>;
  votePoll?(post: UPost, choices: number[]): Promise<UPost['poll']>;
  report(target: { post?: UPost; profile?: UProfile }, reason: ReportReason, comment: string): Promise<void>;

  // Composing
  publish(draft: ComposeDraft): Promise<UPost | undefined>;

  // Profiles & relationships
  getProfile(actor: string): Promise<UProfile>;
  getFollowers(actor: string, cursor?: string): Promise<Page<UProfile>>;
  getFollowing(actor: string, cursor?: string): Promise<Page<UProfile>>;
  follow(profile: UProfile): Promise<void>;
  unfollow(profile: UProfile): Promise<void>;
  mute(profile: UProfile, mute: boolean): Promise<void>;
  block(profile: UProfile, block: boolean): Promise<void>;
  updateProfile(input: { displayName?: string; description?: string; avatar?: File; banner?: File }): Promise<void>;
  getFollowRequests?(): Promise<UProfile[]>;
  answerFollowRequest?(profileId: string, accept: boolean): Promise<void>;
  getMutes?(cursor?: string): Promise<Page<UProfile>>;
  getBlocks?(cursor?: string): Promise<Page<UProfile>>;

  // Notifications
  getNotifications(cursor?: string, filter?: 'all' | 'mentions'): Promise<Page<UNotification>>;
  getUnreadCount(): Promise<number>;
  markNotificationsRead(): Promise<void>;

  // Search & explore
  search(query: string, kind: SearchKind, cursor?: string): Promise<SearchResults>;
  getTrends(): Promise<UTrend[]>;
  getSuggestedProfiles?(): Promise<UProfile[]>;
  searchFeedGenerators?(query: string): Promise<UFeedGenerator[]>;
  saveFeedGenerator?(uri: string, save: boolean, pinned?: boolean): Promise<void>;
  getFeedGenerator?(uri: string): Promise<UFeedGenerator>;
  /** Reading position stored on the server (Mastodon markers): ID of the last read post. */
  getReadMarker?(feedId: string): Promise<string | undefined>;
  setReadMarker?(feedId: string, postId: string): Promise<void>;

  // Bluesky: starter packs
  getStarterPacks?(actor: string): Promise<UStarterPack[]>;
  getStarterPack?(uri: string): Promise<UStarterPack>;
  saveStarterPack?(input: { uri?: string; name: string; description?: string; memberIds?: string[]; feedUris?: string[] }): Promise<string>;
  deleteStarterPack?(uri: string): Promise<void>;
  /** Follows everybody at once; resolves to the number of new follows. */
  followAll?(profiles: UProfile[]): Promise<number>;

  // Bluesky: moderation lists
  getListInfo?(listId: string): Promise<UList & { creator?: UAuthor; subscription?: 'mute' | 'block'; isOwn?: boolean }>;
  getModListSubscriptions?(): Promise<(UList & { subscription: 'mute' | 'block'; creator?: UAuthor })[]>;
  subscribeModList?(listId: string, mode: 'mute' | 'block' | 'none'): Promise<void>;

  // Bluesky: reply/quote settings and hidden replies
  getInteractionSettings?(post: UPost): Promise<UInteractionSettings>;
  setInteractionSettings?(post: UPost, settings: UInteractionSettings): Promise<void>;
  /** Hides or shows again a reply below one of the user's own threads. */
  hideReply?(reply: UPost, hide: boolean): Promise<void>;

  // Mastodon: scheduled posts, notification requests, server blocks
  getScheduledPosts?(): Promise<UScheduledPost[]>;
  reschedulePost?(id: string, scheduledAt: string): Promise<void>;
  cancelScheduledPost?(id: string): Promise<void>;
  getNotificationRequests?(): Promise<UNotificationRequest[]>;
  answerNotificationRequest?(id: string, accept: boolean): Promise<void>;
  getNotificationRequestItems?(accountId: string): Promise<UNotification[]>;
  getNotificationPolicy?(): Promise<UNotificationPolicy>;
  setNotificationPolicy?(policy: Partial<UNotificationPolicy>): Promise<void>;
  // Pixelfed: stories (visible for 24 hours)
  getStories?(): Promise<{ self?: UStoryGroup; groups: UStoryGroup[] }>;
  markStorySeen?(id: string): Promise<void>;
  replyToStory?(id: string, text: string): Promise<void>;
  postStory?(file: File, duration: number, opts?: { canReply?: boolean; canReact?: boolean }): Promise<void>;
  deleteStory?(id: string): Promise<void>;

  // Pixelfed: the user's own collections of photo posts
  getPixelfedCollections?(accountId: string): Promise<UPixelfedCollection[]>;
  getPixelfedCollection?(id: string): Promise<UPixelfedCollection>;
  getPixelfedCollectionItems?(id: string, cursor?: string): Promise<Page<UPost>>;
  createPixelfedCollection?(input: { title: string; description?: string; visibility: UPixelfedCollection['visibility'] }): Promise<UPixelfedCollection>;
  updatePixelfedCollection?(id: string, input: { title: string; description?: string; visibility: UPixelfedCollection['visibility'] }): Promise<void>;
  deletePixelfedCollection?(id: string): Promise<void>;
  addToPixelfedCollection?(collectionId: string, postId: string): Promise<void>;
  removeFromPixelfedCollection?(collectionId: string, postId: string): Promise<void>;
  getBlockedDomains?(): Promise<string[]>;
  blockDomain?(domain: string, block: boolean): Promise<void>;

  // Mastodon 4.6+: collections (recommended accounts)
  getCollections?(actorId: string): Promise<UCollection[]>;
  getCollection?(id: string): Promise<{ collection: UCollection; accounts: UProfile[] }>;
  saveCollection?(input: { id?: string; name: string; description?: string; sensitive?: boolean; discoverable?: boolean; tag?: string; accountIds?: string[] }): Promise<UCollection>;
  deleteCollection?(id: string): Promise<void>;
  addToCollection?(collectionId: string, profile: UProfile): Promise<void>;
  removeFromCollection?(collectionId: string, itemId: string): Promise<void>;
  /** Withdraws the user's own inclusion in someone else's collection. */
  revokeCollectionItem?(collectionId: string, itemId: string): Promise<void>;

  /** Extended profile editing (Mastodon /api/v1/profile). */
  getProfileDetails?(): Promise<UProfileDetails>;
  updateProfileDetails?(input: Partial<UProfileDetails> & { avatarFile?: File; bannerFile?: File }): Promise<void>;

  // The user's own filters
  getMutedWords?(): Promise<UMutedWord[]>;
  addMutedWord?(word: UMutedWord): Promise<void>;
  removeMutedWord?(word: UMutedWord): Promise<void>;
  getFilters?(): Promise<UFilter[]>;
  saveFilter?(filter: UFilter): Promise<void>;
  deleteFilter?(id: string): Promise<void>;
  getLabelers?(): Promise<ULabeler[]>;
  findLabeler?(handleOrDid: string): Promise<ULabeler>;
  subscribeLabeler?(did: string, subscribe: boolean): Promise<void>;
  setLabelPreference?(labelerDid: string, label: string, setting: 'ignore' | 'warn' | 'hide'): Promise<void>;

  // Moderation of communities (Lemmy, PieFed)
  /** May the account moderate this post? (synchronous, from cached permissions) */
  canModerate?(post: UPost): boolean;
  modRemove?(post: UPost, removed: boolean, reason?: string): Promise<void>;
  modLock?(post: UPost, locked: boolean): Promise<void>;
  modFeature?(post: UPost, featured: boolean): Promise<void>;
  modBanAuthor?(post: UPost, ban: boolean, reason: string, days?: number): Promise<void>;
  getReports?(unresolvedOnly: boolean, cursor?: string): Promise<Page<UReport>>;
  resolveReport?(report: UReport, resolved: boolean): Promise<void>;
  /** Feedback to a custom feed: more or fewer posts like this one. */
  sendFeedFeedback?(post: UPost, more: boolean): Promise<void>;
  followHashtag?(tag: string, follow: boolean): Promise<void>;
  getFollowedHashtags?(): Promise<string[]>;

  // Lists
  getLists(actor?: string): Promise<UList[]>;
  getListFeed(listId: string, cursor?: string): Promise<Page<UPost>>;
  getListMembers(listId: string, cursor?: string): Promise<Page<UProfile>>;
  createList(input: { name: string; description?: string; purpose?: 'curate' | 'moderation' }): Promise<UList>;
  deleteList(listId: string): Promise<void>;
  addToList(listId: string, profile: UProfile): Promise<void>;
  removeFromList(listId: string, profile: UProfile): Promise<void>;

  // Direct messages
  listConversations(cursor?: string): Promise<Page<UConversation>>;
  getMessages(convoId: string, cursor?: string): Promise<Page<UMessage>>;
  sendMessage(convoId: string, text: string): Promise<UMessage | undefined>;
  startConversation?(profile: UProfile): Promise<string>;
  markConversationRead?(convoId: string): Promise<void>;
  getMessageUnreadCount?(): Promise<number>;

  // Searching people to mention, for auto-completion
  typeahead(query: string): Promise<UProfile[]>;

  /** Resolves an external/foreign URL (profile or post) through this instance. */
  resolveUrl?(url: string): Promise<{ type: 'post' | 'profile'; id: string } | undefined>;
}

export interface ClientFeatures {
  visibility: boolean;
  contentWarning: boolean;
  selfLabels: boolean;
  polls: boolean;
  quotes: boolean;
  edit: boolean;
  bookmarks: boolean;
  threadgate: boolean;
  customFeeds: boolean;
  hashtagsFollow: boolean;
  translation: boolean;
  scheduled: boolean;
  directMessages: 'chat' | 'statuses' | 'none';
  /** Mastodon 4.6+: collections */
  collections?: boolean;
  /** Reposts/boosts are possible */
  reposts: boolean;
  /** Up- and downvotes instead of likes (Lemmy, PeerTube) */
  votes: boolean;
  /** New posts need a title (Lemmy, PeerTube) */
  titleRequired: boolean;
  /** New posts need a community (Lemmy) */
  communityRequired: boolean;
  /** New posts need a video (PeerTube) or media (Spark) */
  mediaRequired: 'video' | 'any' | false;
  /** Following people is possible (Lemmy: no, only communities) */
  followUsers: boolean;
  likesTab: boolean;
  mediaGrid: boolean; // Pixelfed: profiles as a photo grid
  video: boolean;
  maxChars: number;
  maxMedia: number;
}

export class NotSupportedError extends Error {
  constructor(what: string) {
    super(`${what} wird von diesem Netzwerk nicht unterstützt.`);
  }
}
