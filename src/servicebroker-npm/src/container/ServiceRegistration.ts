import { ServiceMoniker } from '../ServiceMoniker'
import { IBrokeredServiceContainer } from './IBrokeredServiceContainer'
import { ServiceAudience } from './ServiceAudience'

export class ServiceRegistration {
	/**
	 * Initializes a new instance of the ServiceRegistration class.
	 * @param audience the intended audiences for this service.
	 * @param allowGuestClients retained for compatibility; guest audiences are no longer supported.
	 * @param profferCallback an optional callback that should be invoked the first time this service is activated in order to proffer the service to the container, or a promise that resolves when the service is proffered.
	 */
	constructor(
		public readonly audience: ServiceAudience,
		/** @deprecated Guest audiences are no longer supported. */
		public readonly allowGuestClients: boolean,
		public profferCallback?: ((container: IBrokeredServiceContainer, moniker: ServiceMoniker) => Promise<void> | void) | Promise<void>
	) {}

	/** Gets a value indicating whether this service is exposed to local clients relative to itself. */
	get isExposedLocally() {
		return (this.audience & ServiceAudience.local) !== ServiceAudience.none
	}

	/** @deprecated Cross-machine audiences are no longer supported. */
	get isExposedRemotely(): boolean {
		return false
	}

	isExposedTo(consumingAudience: ServiceAudience) {
		return (consumingAudience & ~ServiceAudience.local) === ServiceAudience.none && (consumingAudience & this.audience) === consumingAudience
	}
}
