export enum ServiceSource {
	/**
	 * The services are proffered from within this process.
	 */
	sameProcess,

	/**
	 * The services are proffered by local (and trusted) sources, outside this process.
	 */
	otherProcessOnSameMachine,

	/**
	 * @deprecated Cross-machine service sources are no longer supported.
	 */
	trustedServer,

	/**
	 * @deprecated Cross-machine service sources are no longer supported.
	 */
	untrustedServer,
}
