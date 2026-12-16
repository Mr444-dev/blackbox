using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Blackbox.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class LeaseOutboxDispatch : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTime>(
                name: "available_at",
                table: "outbox_messages",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "lease_id",
                table: "outbox_messages",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "ix_outbox_dispatch",
                table: "outbox_messages",
                columns: new[] { "created_at", "id" },
                filter: "status IN ('Pending', 'Processing')");

            migrationBuilder.CreateIndex(
                name: "ix_outbox_trace",
                table: "outbox_messages",
                columns: new[] { "message_key", "created_at" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ix_outbox_dispatch",
                table: "outbox_messages");

            migrationBuilder.DropIndex(
                name: "ix_outbox_trace",
                table: "outbox_messages");

            migrationBuilder.DropColumn(
                name: "available_at",
                table: "outbox_messages");

            migrationBuilder.DropColumn(
                name: "lease_id",
                table: "outbox_messages");
        }
    }
}
