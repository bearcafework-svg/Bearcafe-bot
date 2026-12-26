// ===================================================
// src/features/security/permissionAuditor.js — ตรวจสอบสิทธิ์อันตรายและ Role Hierarchy
// ===================================================

const { PermissionFlagsBits } = require("discord.js");
const logger = require("../../../utils/logger");

/**
 * ตรวจสอบ Role Hierarchy และสิทธิ์อันตรายใน Server
 */
async function auditGuildPermissions(guild) {
  try {
    const roles = await guild.roles.fetch();
    const me = await guild.members.fetchMe();
    const highestBotRole = me?.roles?.highest || guild.roles.everyone;
    const highestBotRoleName = highestBotRole?.name || "unknown";
    const highestBotRolePos = highestBotRole?.position ?? 0;

    const dangerousRoles = roles.filter((role) => {
      if (role.id === guild.id || role.managed) return false;
      const p = role.permissions;
      return (
        p.has(PermissionFlagsBits.Administrator) ||
        p.has(PermissionFlagsBits.ManageGuild) ||
        p.has(PermissionFlagsBits.ManageRoles) ||
        p.has(PermissionFlagsBits.ManageChannels)
      );
    });

    logger.info(
      `[permissionAuditor] Guild ${guild.name}: Bot Highest Role: "${highestBotRoleName}" (Pos: ${highestBotRolePos}). Found ${dangerousRoles.size} roles with elevated permissions.`
    );

    return {
      highestBotRoleName,
      highestBotRolePos,
      dangerousRoleCount: dangerousRoles.size,
      dangerousRoleNames: dangerousRoles.map((r) => r.name),
    };
  } catch (err) {
    logger.error(`[permissionAuditor] Error auditing permissions: ${err.message}`);
    return null;
  }
}

module.exports = {
  auditGuildPermissions,
};
