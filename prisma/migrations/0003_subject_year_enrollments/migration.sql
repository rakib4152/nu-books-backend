-- Migration: 0003_subject_year_enrollments
-- Adds subject_year_enrollments to scope each user to their assigned Subject + Year(s)
-- Enforced by API Gateway & Hostinger Daemon middleware (redirects cross-year attempts to Contact Page).

CREATE TABLE IF NOT EXISTS `subject_year_enrollments` (
    `id` VARCHAR(36) NOT NULL,
    `userId` VARCHAR(36) NOT NULL,
    `subjectYearId` VARCHAR(36) NOT NULL,
    `status` ENUM('ACTIVE', 'EXPIRED', 'REVOKED') NOT NULL DEFAULT 'ACTIVE',
    `enrolledAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiresAt` DATETIME(3) NULL,
    UNIQUE INDEX `subject_year_enrollments_userId_subjectYearId_key`(`userId`, `subjectYearId`),
    INDEX `subject_year_enrollments_userId_idx`(`userId`),
    INDEX `subject_year_enrollments_subjectYearId_idx`(`subjectYearId`),
    PRIMARY KEY (`id`),
    CONSTRAINT `subject_year_enrollments_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `subject_year_enrollments_subjectYearId_fkey` FOREIGN KEY (`subjectYearId`) REFERENCES `subject_years`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
