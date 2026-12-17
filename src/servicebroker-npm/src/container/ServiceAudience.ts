export enum ServiceAudience {
	/**
	 * No flags. The service is not available to anyone.
	 * When used for a filtered view, it means apply no filters (all services are available).
	 */
	none = 0x0,
	/**
	 * Services are available for clients running in the same process.
	 * They will not be available from other processes (e.g. ServiceHub services).
	 */
	process = 0x1,

	/**
	 * The service is available for clients that support this process (e.g. ServiceHub services). These always run on the same machine and user account.
	 */
	local = process | 0x2,

	/**
	 * @deprecated The Live Share guest audience is no longer supported.
	 */
	liveShareGuest = 0x400,

	/**
	 * @deprecated Use {@link ServiceAudience.local} for same-machine clients.
	 */
	allClientsIncludingGuests = local | liveShareGuest,
}
