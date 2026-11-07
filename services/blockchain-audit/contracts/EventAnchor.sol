// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Stores one immutable audit hash per business event.
contract EventAnchor {
    address public immutable owner;
    mapping(bytes32 => bytes32) private eventHashes;

    event EventAnchored(bytes32 indexed eventId, bytes32 indexed eventHash, uint256 anchoredAt);

    error OnlyOwner();
    error EmptyValue();
    error HashConflict(bytes32 eventId, bytes32 existingHash, bytes32 requestedHash);

    constructor() {
        owner = msg.sender;
    }

    function anchor(bytes32 eventId, bytes32 eventHash) external {
        if (msg.sender != owner) revert OnlyOwner();
        if (eventId == bytes32(0) || eventHash == bytes32(0)) revert EmptyValue();

        bytes32 existingHash = eventHashes[eventId];
        if (existingHash != bytes32(0)) {
            if (existingHash != eventHash) revert HashConflict(eventId, existingHash, eventHash);
            return;
        }

        eventHashes[eventId] = eventHash;
        emit EventAnchored(eventId, eventHash, block.timestamp);
    }

    function getHash(bytes32 eventId) external view returns (bytes32) {
        return eventHashes[eventId];
    }
}
