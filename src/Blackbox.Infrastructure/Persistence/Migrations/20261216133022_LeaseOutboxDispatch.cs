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

            // The Kafka key for inventory events is the SKU. Index the common JSON envelope.
            migrationBuilder.Sql("""
                CREATE INDEX ix_outbox_trace
                ON outbox_messages ((payload ->> 'WorkflowId'), created_at, id);
                """);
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
