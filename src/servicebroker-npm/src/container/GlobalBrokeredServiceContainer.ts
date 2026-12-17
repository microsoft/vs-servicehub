import * as immutable from 'immutable'
import type { BrokeredServiceFactory, IBrokeredServiceContainer } from './IBrokeredServiceContainer'
import type { ServiceRegistration } from './ServiceRegistration'
import { ServiceSource } from './ServiceSource'
import type { IProffered } from './IProffered'
import { View } from './View'
import { ProfferedServiceFactory } from './ProfferedServiceFactory'
import { ServiceAudience } from './ServiceAudience'
import { MissingBrokeredServiceErrorCode } from './MissingBrokeredServiceErrorCode'
import { ClientCredentialsPolicy } from './ClientCredentialsPolicy'
import { MultiplexingStream } from 'nerdbank-streams'
import { ProfferedRemoteServiceBroker } from './ProfferedRemoteServiceBroker'
import { ProfferedServiceBroker } from './ProfferedServiceBroker'
import { ServiceMonikerValue } from './ServiceMonikerValue'
import { IDisposable } from '../IDisposable'
import { IRemoteServiceBroker } from '../IRemoteServiceBroker'
import { IServiceBroker } from '../IServiceBroker'
import { ServiceActivationOptions } from '../ServiceActivationOptions'
import { ServiceMoniker } from '../ServiceMoniker'
import { ServiceRpcDescriptor } from '../ServiceRpcDescriptor'

export class GlobalBrokeredServiceContainer implements IBrokeredServiceContainer {
	/** Defines the order of sources to check for locally proffered services. */
	private static readonly preferredSourceOrderForLocalServices = [ServiceSource.sameProcess, ServiceSource.otherProcessOnSameMachine]

	private profferedServiceIndex = immutable.Map<ServiceSource, immutable.Map<ServiceMonikerValue, IProffered>>()
	private registeredServices = immutable.Map<ServiceMonikerValue, ServiceRegistration>()

	private readonly localUserCredentials = immutable.Map<string, string>()

	constructor() {}

	register(
		services: {
			moniker: ServiceMoniker
			registration: ServiceRegistration
		}[]
	): IDisposable {
		let registeredServices = this.registeredServices
		const services2 = services.map(o => {
			return { moniker: ServiceMonikerValue.from(o.moniker), registration: o.registration }
		})
		services2.forEach(service => {
			if (this.registeredServices.has(service.moniker)) {
				throw new Error(`${ServiceMoniker.toString(service.moniker)} is already registered.`)
			}

			registeredServices = registeredServices.set(service.moniker, service.registration)
		})

		this.registeredServices = registeredServices

		let removed = false
		return {
			dispose: () => {
				if (!removed) {
					services2.forEach(service => (this.registeredServices = this.registeredServices.delete(service.moniker)))
					removed = true
				}
			},
		}
	}

	profferServiceFactory(descriptor: ServiceRpcDescriptor, factory: BrokeredServiceFactory): IDisposable {
		return this.profferInternal(new ProfferedServiceFactory(this, descriptor, factory))
	}

	profferServiceBroker(serviceBroker: IServiceBroker, serviceMonikers: readonly ServiceMoniker[]): IDisposable {
		return this.profferInternal(new ProfferedServiceBroker(this, serviceBroker, ServiceSource.sameProcess, serviceMonikers))
	}

	profferRemoteServiceBroker(
		serviceBroker: IRemoteServiceBroker,
		multiplexingStream: MultiplexingStream | null,
		source: ServiceSource,
		serviceMonikers: Readonly<ServiceMoniker[]> | null
	): IDisposable {
		if (source === ServiceSource.sameProcess) {
			throw new Error('Use the proffer method for local services when they are in the same process.')
		}

		if (source !== ServiceSource.otherProcessOnSameMachine) {
			throw new Error(`Service source '${source}' is not supported.`)
		}

		return this.profferInternal(
			new ProfferedRemoteServiceBroker(
				this,
				serviceBroker,
				multiplexingStream,
				source,
				this.getAllowedMonikers(serviceMonikers?.map(ServiceMonikerValue.from) ?? null)
			)
		)
	}

	getFullAccessServiceBroker(): IServiceBroker & IRemoteServiceBroker {
		return new View(this, ServiceAudience.process, this.localUserCredentials, ClientCredentialsPolicy.requestOverridesDefault)
	}

	/**
	 * Gets a filtered service broker for a consumer on the same machine.
	 * @param audience The architectural position of the consumer.
	 * @param clientCredentials The client credentials to associate with this consumer, if less trusted.
	 * @param credentialPolicy How to apply the client credentials to individual service requests.
	 * @returns The custom service broker.
	 */
	getLimitedAccessServiceBroker(
		audience: ServiceAudience,
		clientCredentials: immutable.Map<string, string>,
		credentialPolicy: ClientCredentialsPolicy
	): IServiceBroker & IRemoteServiceBroker {
		return new View(this, audience, clientCredentials, credentialPolicy)
	}

	getSecureServiceBroker(options?: ServiceActivationOptions): IServiceBroker {
		const clientCredentials = options?.clientCredentials
			? immutable.Map<string, string>(Object.entries(options.clientCredentials))
			: immutable.Map<string, string>()

		return new View(this, ServiceAudience.process, clientCredentials, ClientCredentialsPolicy.requestOverridesDefault)
	}

	getServiceRegistration(moniker: ServiceMonikerValue): { registration: ServiceRegistration; matchingMoniker: ServiceMonikerValue } | null {
		let match = this.registeredServices.get(moniker)
		if (match) {
			return { registration: match, matchingMoniker: moniker }
		}

		if (moniker.version) {
			const versionlessMoniker = new ServiceMonikerValue(moniker.name)
			return this.getServiceRegistration(versionlessMoniker)
		}

		return null
	}

	async getProfferingSource(
		serviceMoniker: ServiceMoniker,
		consumingAudience: ServiceAudience
	): Promise<{ proffered?: IProffered; errorCode: MissingBrokeredServiceErrorCode }> {
		const serviceMonikerValue = ServiceMonikerValue.from(serviceMoniker)
		const { registration, matchingMoniker } = this.getServiceRegistration(serviceMonikerValue) || {}
		if (!registration || !matchingMoniker) {
			return {
				errorCode: MissingBrokeredServiceErrorCode.notLocallyRegistered,
			}
		}

		if (!registration.isExposedTo(consumingAudience)) {
			return {
				errorCode: MissingBrokeredServiceErrorCode.serviceAudienceMismatch,
			}
		}

		if (registration.profferCallback) {
			// We should only invoke a registration callback *once*,
			// but if it returns a promise, we and all subsequent consumers must wait for it to resolve.
			if (typeof registration.profferCallback === 'function') {
				const callbackResult = registration.profferCallback(this, serviceMoniker)
				registration.profferCallback = callbackResult ? callbackResult : undefined
			}

			await registration.profferCallback
		}

		for (const source of GlobalBrokeredServiceContainer.preferredSourceOrderForLocalServices) {
			const proffersFromSource = this.profferedServiceIndex.get(source)
			if (proffersFromSource) {
				const proffered = proffersFromSource.get(matchingMoniker)
				if (proffered) {
					return {
						proffered,
						errorCode: MissingBrokeredServiceErrorCode.noExplanation,
					}
				}
			}
		}

		return {
			errorCode: MissingBrokeredServiceErrorCode.serviceFactoryNotProffered,
		}
	}

	removeRegistrations(proffered: IProffered) {
		const oldIndex = this.profferedServiceIndex
		const profferedServices = this.profferedServiceIndex.get(proffered.source)
		if (profferedServices) {
			this.profferedServiceIndex = this.profferedServiceIndex.set(proffered.source, profferedServices.removeAll(proffered.monikers))
		}

		this.onAvailabilityChanged(oldIndex, proffered)
	}

	onAvailabilityChanged(
		old: immutable.Map<ServiceSource, immutable.Map<ServiceMoniker, IProffered>> | null,
		proffered: IProffered,
		impactedServices?: ServiceMoniker[]
	) {
		// TODO: code here
	}

	/**
	 * Indexes registered same-machine services; activation still checks the consumer's audience.
	 */
	private getAllowedMonikers(serviceMonikers: readonly ServiceMonikerValue[] | null) {
		return serviceMonikers === null
			? [...this.registeredServices.keys()]
			: serviceMonikers.filter(moniker => this.registeredServices.has(moniker))
	}

	private profferInternal(proffered: IProffered): IDisposable {
		const oldIndex = this.profferedServiceIndex

		let monikerAndProffer: immutable.Map<ServiceMonikerValue, IProffered> = this.profferedServiceIndex.get(proffered.source) ?? immutable.Map()
		const unregisteredMonikers: ServiceMoniker[] = []
		proffered.monikers.forEach(moniker => {
			if (!this.registeredServices.has(moniker)) {
				unregisteredMonikers.push(moniker)
			}

			if (monikerAndProffer.has(moniker)) {
				throw new Error(`${ServiceMoniker.toString(moniker)} is already proffered.`)
			}

			monikerAndProffer = monikerAndProffer.set(moniker, proffered)
		})

		if (unregisteredMonikers.length > 0) {
			throw new Error(`Cannot proffer unregistered service(s): ${unregisteredMonikers.map(m => ServiceMoniker.toString(m)).join(', ')}`)
		}

		// Index each service, and also validate that all proffered services are registered.
		this.profferedServiceIndex = this.profferedServiceIndex.set(proffered.source, monikerAndProffer)

		this.onAvailabilityChanged(oldIndex, proffered)

		return proffered
	}
}
