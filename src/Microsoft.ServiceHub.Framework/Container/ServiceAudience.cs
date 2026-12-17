// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for full license information.

using Microsoft.ServiceHub.Framework;

namespace Microsoft.VisualStudio.Shell.ServiceBroker;

/// <summary>
/// Identifies various audiences that may want or need to access a service.
/// When used to register a service (e.g. ProvideBrokeredServiceAttribute)
/// it determines which local clients can access the service.
/// </summary>
/// <remarks>
/// This enum may also be used as a filter when constructing an <see cref="IServiceBroker"/>
/// where each flag reduces the set of services available as only services that specify every flag
/// in the filter are available.
/// </remarks>
[Flags]
public enum ServiceAudience
{
	/// <summary>
	/// No flags. The service is not available to anyone.
	/// When used for a filtered view, it means apply no filters (all services are available).
	/// </summary>
	None = 0x0,

	/// <summary>
	/// Services are available for clients running in the same process (or <see cref="AppDomain" /> on the .NET Framework).
	/// They will not be available from other processes (e.g. ServiceHub services).
	/// </summary>
	Process = 0x1,

	/// <summary>
	/// The service is available for clients that support this process (e.g. ServiceHub services). These always run on the same machine and user account.
	/// </summary>
	Local = Process | 0x2,

	/// <summary>
	/// Formerly identified the client of a Visual Studio Online exclusive connection.
	/// </summary>
	[Obsolete("The Visual Studio Online exclusive client audience is no longer supported.")]
	RemoteExclusiveClient = 0x100,

	/// <summary>
	/// Formerly identified Live Share guests.
	/// </summary>
	[Obsolete("The Live Share guest audience is no longer supported.")]
	LiveShareGuest = 0x400,

	/// <summary>
	/// Formerly identified the server of a Visual Studio Online exclusive connection.
	/// </summary>
	[Obsolete("The Visual Studio Online exclusive server audience is no longer supported.")]
	RemoteExclusiveServer = 0x800,

	/// <summary>
	/// Formerly combined the local, exclusive client, and Live Share guest audiences.
	/// </summary>
	[Obsolete("The Live Share and Visual Studio Online audiences are no longer supported. Use Local for same-machine clients.")]
	AllClientsIncludingGuests = Local | RemoteExclusiveClient | LiveShareGuest,

	/// <summary>
	/// The service is considered part of the public SDK,
	/// and thus is available to 3rd party clients that are only privileged to access public SDK services.
	/// This flag should only be specified for public services that have stable APIs.
	/// This flag must be combined with other flags to indicate which clients are allowed to request this service.
	/// </summary>
	PublicSdk = 0x10000000,
}
