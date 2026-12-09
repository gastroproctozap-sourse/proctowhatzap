-- Additive B2-H schema only; apply only after the legacy baseline is verified.
ALTER TABLE `sessionaccess`
  ADD COLUMN `canHandle` BOOLEAN NOT NULL DEFAULT FALSE AFTER `userId`;

CREATE TABLE `conversationattendance` (
  `id` VARCHAR(191) NOT NULL,
  `sessionId` VARCHAR(191) NOT NULL,
  `remoteJid` VARCHAR(191) NOT NULL,
  `jidHash` BINARY(32) NOT NULL,
  `state` ENUM('AUTOMATED', 'HUMAN_ACTIVE') NOT NULL DEFAULT 'AUTOMATED',
  `assignedUserId` VARCHAR(191) NULL,
  `version` BIGINT NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `conversationattendance_sessionId_jidHash_key` (`sessionId`, `jidHash`),
  KEY `conversationattendance_sessionId_state_idx` (`sessionId`, `state`),
  KEY `conversationattendance_assignedUserId_idx` (`assignedUserId`),
  CONSTRAINT `conversationattendance_sessionId_fkey`
    FOREIGN KEY (`sessionId`) REFERENCES `session` (`id`)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `conversationattendance_assignedUserId_fkey`
    FOREIGN KEY (`assignedUserId`) REFERENCES `user` (`id`)
    ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `conversationevent` (
  `id` VARCHAR(191) NOT NULL,
  `attendanceId` VARCHAR(191) NOT NULL,
  `sessionIdSnapshot` VARCHAR(191) NOT NULL,
  `sessionOwnerIdSnapshot` VARCHAR(191) NOT NULL,
  `conversationHash` BINARY(32) NOT NULL,
  `conversationHashKeyVersion` INT NOT NULL,
  `type` ENUM(
    'ASSUMED',
    'TRANSFERRED',
    'RELEASED',
    'SESSION_DELETED',
    'LEGACY_IMPORTED',
    'EXTERNAL_INTERVENTION',
    'AI_DISPATCH_CLAIMED',
    'AI_DISPATCH_UNKNOWN'
  ) NOT NULL,
  `actorType` ENUM('USER', 'SYSTEM', 'EXTERNAL') NOT NULL,
  `actorId` VARCHAR(191) NULL,
  `previousState` ENUM('AUTOMATED', 'HUMAN_ACTIVE') NULL,
  `state` ENUM('AUTOMATED', 'HUMAN_ACTIVE') NOT NULL,
  `previousAssigneeId` VARCHAR(191) NULL,
  `assigneeId` VARCHAR(191) NULL,
  `version` BIGINT NOT NULL,
  `idempotencyKey` VARCHAR(128) NOT NULL,
  `commandSignature` TEXT NOT NULL,
  `occurredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `conversationevent_attendanceId_idempotencyKey_key` (`attendanceId`, `idempotencyKey`),
  KEY `conversationevent_attendanceId_version_idx` (`attendanceId`, `version`),
  KEY `conversationevent_actorId_occurredAt_idx` (`actorId`, `occurredAt`),
  KEY `conversationevent_sessionSnapshot_hashVer_hash_time_idx`
    (`sessionIdSnapshot`, `conversationHashKeyVersion`, `conversationHash`, `occurredAt`)
) ENGINE=InnoDB DEFAULT CHARACTER SET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
