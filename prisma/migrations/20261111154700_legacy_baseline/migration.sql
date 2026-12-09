CREATE TABLE `authstate` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `key` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `value` json NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `AuthState_sessionId_key_key` (`sessionId`,`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `user` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `name` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `email` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `password` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `role` enum('SUPERADMIN','OWNER','STAFF') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'OWNER',
  `apiKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `User_email_key` (`email`),
  UNIQUE KEY `User_apiKey_key` (`apiKey`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `session` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `userId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `name` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `status` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'DISCONNECTED',
  `qr` text COLLATE utf8mb4_unicode_ci,
  `config` json DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `Session_sessionId_key` (`sessionId`),
  KEY `Session_userId_fkey` (`userId`),
  CONSTRAINT `Session_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `user` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `autoreply` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `keyword` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `matchType` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `response` text COLLATE utf8mb4_unicode_ci,
  `isMedia` tinyint(1) NOT NULL DEFAULT '0',
  `mediaUrl` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `mediaType` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `triggerType` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'ALL',
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `AutoReply_sessionId_fkey` (`sessionId`),
  CONSTRAINT `AutoReply_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `botconfig` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT '1',
  `botName` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'WA-AKG Bot',
  `botMode` enum('ALL','OWNER','SPECIFIC','BLACKLIST') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'OWNER',
  `botAllowedJids` json DEFAULT NULL,
  `botBlockedJids` json DEFAULT NULL,
  `autoReplyMode` enum('ALL','OWNER','SPECIFIC','BLACKLIST') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'ALL',
  `autoReplyAllowedJids` json DEFAULT NULL,
  `autoReplyBlockedJids` json DEFAULT NULL,
  `enableSticker` tinyint(1) NOT NULL DEFAULT '1',
  `enableVideoSticker` tinyint(1) NOT NULL DEFAULT '1',
  `maxStickerDuration` int NOT NULL DEFAULT '10',
  `enablePing` tinyint(1) NOT NULL DEFAULT '1',
  `enableUptime` tinyint(1) NOT NULL DEFAULT '1',
  `removeBgApiKey` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `prefix` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '#',
  `antiSpamEnabled` tinyint(1) NOT NULL DEFAULT '0',
  `spamLimit` int NOT NULL DEFAULT '5',
  `spamInterval` int NOT NULL DEFAULT '10',
  `spamDelayMin` int NOT NULL DEFAULT '1000',
  `spamDelayMax` int NOT NULL DEFAULT '3000',
  `welcomeMessage` text COLLATE utf8mb4_unicode_ci,
  `autoRead` tinyint(1) NOT NULL DEFAULT '0',
  `alwaysOnline` tinyint(1) NOT NULL DEFAULT '0',
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `BotConfig_sessionId_key` (`sessionId`),
  CONSTRAINT `BotConfig_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `broadcastlog` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `message` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `total` int NOT NULL,
  `sent` int NOT NULL DEFAULT '0',
  `failed` int NOT NULL DEFAULT '0',
  `status` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'running',
  `delay` int NOT NULL DEFAULT '2000',
  `startedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `completedAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `BroadcastLog_sessionId_idx` (`sessionId`),
  KEY `BroadcastLog_sessionId_startedAt_idx` (`sessionId`,`startedAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `broadcastrecipient` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `broadcastLogId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `jid` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `status` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending',
  `error` text COLLATE utf8mb4_unicode_ci,
  `sentAt` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `BroadcastRecipient_broadcastLogId_idx` (`broadcastLogId`),
  CONSTRAINT `BroadcastRecipient_broadcastLogId_fkey` FOREIGN KEY (`broadcastLogId`) REFERENCES `broadcastlog` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `contact` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `jid` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `lid` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `name` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `notify` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `verifiedName` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `remoteJidAlt` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `profilePic` text COLLATE utf8mb4_unicode_ci,
  `data` json DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `Contact_sessionId_jid_key` (`sessionId`,`jid`),
  CONSTRAINT `Contact_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `group` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `jid` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `subject` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `description` text COLLATE utf8mb4_unicode_ci,
  `ownerJid` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `participants` json DEFAULT NULL,
  `creation` datetime(3) DEFAULT NULL,
  `restrict` tinyint(1) DEFAULT NULL,
  `announce` tinyint(1) DEFAULT NULL,
  `metadata` json DEFAULT NULL,
  `inviteCode` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `isCommunity` tinyint(1) NOT NULL DEFAULT '0',
  `linkedParentJid` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `Group_sessionId_jid_key` (`sessionId`,`jid`),
  CONSTRAINT `Group_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `label` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `name` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `color` int NOT NULL DEFAULT '0',
  `colorHex` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '#FF0000',
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `Label_sessionId_name_key` (`sessionId`,`name`),
  KEY `Label_sessionId_idx` (`sessionId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `chatlabel` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `labelId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `chatJid` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `ChatLabel_labelId_chatJid_key` (`labelId`,`chatJid`),
  KEY `ChatLabel_chatJid_idx` (`chatJid`),
  KEY `ChatLabel_labelId_idx` (`labelId`),
  CONSTRAINT `ChatLabel_labelId_fkey` FOREIGN KEY (`labelId`) REFERENCES `label` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `message` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `remoteJid` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `senderJid` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `fromMe` tinyint(1) NOT NULL,
  `keyId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `pushName` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `type` enum('TEXT','IMAGE','VIDEO','AUDIO','DOCUMENT','STICKER','LOCATION','CONTACT') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'TEXT',
  `content` text COLLATE utf8mb4_unicode_ci,
  `mediaUrl` text COLLATE utf8mb4_unicode_ci,
  `status` enum('PENDING','SENT','DELIVERED','READ','FAILED') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'PENDING',
  `timestamp` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `quoteId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `contactId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `Message_sessionId_keyId_key` (`sessionId`,`keyId`),
  KEY `Message_sessionId_remoteJid_idx` (`sessionId`,`remoteJid`),
  KEY `Message_sessionId_remoteJid_timestamp_idx` (`sessionId`,`remoteJid`,`timestamp`),
  KEY `Message_contactId_fkey` (`contactId`),
  CONSTRAINT `Message_contactId_fkey` FOREIGN KEY (`contactId`) REFERENCES `contact` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `Message_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `notification` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `userId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `title` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `message` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `type` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'INFO',
  `read` tinyint(1) NOT NULL DEFAULT '0',
  `href` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `Notification_userId_fkey` (`userId`),
  CONSTRAINT `Notification_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `user` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `scheduledmessage` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `jid` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `content` text COLLATE utf8mb4_unicode_ci,
  `mediaUrl` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `mediaType` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `sendAt` datetime(3) NOT NULL,
  `cronExpression` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `recurrenceRule` text COLLATE utf8mb4_unicode_ci,
  `status` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'PENDING',
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `ScheduledMessage_sessionId_fkey` (`sessionId`),
  CONSTRAINT `ScheduledMessage_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `sessionaccess` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `userId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `SessionAccess_sessionId_userId_key` (`sessionId`,`userId`),
  KEY `SessionAccess_userId_idx` (`userId`),
  KEY `SessionAccess_sessionId_idx` (`sessionId`),
  CONSTRAINT `SessionAccess_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `SessionAccess_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `user` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `story` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `jid` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `content` text COLLATE utf8mb4_unicode_ci,
  `mediaUrl` text COLLATE utf8mb4_unicode_ci,
  `type` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `timestamp` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `viewed` tinyint(1) NOT NULL DEFAULT '0',
  PRIMARY KEY (`id`),
  KEY `Story_sessionId_fkey` (`sessionId`),
  CONSTRAINT `Story_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `systemconfig` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'default',
  `appName` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'WA-AKG',
  `logoUrl` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `faviconUrl` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `timezone` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'Asia/Jakarta',
  `enableRegistration` tinyint(1) NOT NULL DEFAULT '1',
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `webhook` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `userId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `sessionId` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `name` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `url` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `secret` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `events` json NOT NULL,
  `isActive` tinyint(1) NOT NULL DEFAULT '1',
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `Webhook_userId_fkey` (`userId`),
  KEY `Webhook_sessionId_fkey` (`sessionId`),
  CONSTRAINT `Webhook_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `session` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `Webhook_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `user` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `webhooklog` (
  `id` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `webhookId` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `event` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `status` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `requestUrl` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `requestHeaders` json DEFAULT NULL,
  `requestBody` json DEFAULT NULL,
  `responseStatusCode` int DEFAULT NULL,
  `responseBody` text COLLATE utf8mb4_unicode_ci,
  `responseTimeMs` int DEFAULT NULL,
  `errorMessage` text COLLATE utf8mb4_unicode_ci,
  `createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  KEY `WebhookLog_webhookId_idx` (`webhookId`),
  KEY `WebhookLog_webhookId_createdAt_idx` (`webhookId`,`createdAt`),
  CONSTRAINT `WebhookLog_webhookId_fkey` FOREIGN KEY (`webhookId`) REFERENCES `webhook` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
