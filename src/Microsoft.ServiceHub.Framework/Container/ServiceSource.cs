// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for full license information.

namespace Microsoft.VisualStudio.Utilities.ServiceBroker;

/// <summary>
/// Enumerates the possible sources of a brokered service.
/// </summary>
public enum ServiceSource
{
	/// <summary>
	/// The services are proffered from within this process.
	/// </summary>
	SameProcess,

	/// <summary>
	/// The services are proffered by local (and trusted) sources, outside this process.
	/// </summary>
	OtherProcessOnSameMachine,

	/// <summary>
	/// Formerly identified a cross-machine server owned by the same user.
	/// </summary>
	[Obsolete("Cross-machine service sources are no longer supported.")]
	TrustedServer,

	/// <summary>
	/// Formerly identified a cross-machine server owned by another user.
	/// </summary>
	[Obsolete("Cross-machine service sources are no longer supported.")]
	UntrustedServer,

	/// <summary>
	/// Formerly identified the server of a cross-machine exclusive connection.
	/// </summary>
	[Obsolete("Cross-machine service sources are no longer supported.")]
	TrustedExclusiveServer,

	/// <summary>
	/// Formerly identified the client of a cross-machine exclusive connection.
	/// </summary>
	[Obsolete("Cross-machine service sources are no longer supported.")]
	TrustedExclusiveClient,
}
