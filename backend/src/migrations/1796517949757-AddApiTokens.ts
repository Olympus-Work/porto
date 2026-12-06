import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddApiTokens1796517949757 implements MigrationInterface {
  name = 'AddApiTokens1796517949757';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE "api_tokens" (
                "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
                "userId" uuid NOT NULL,
                "name" character varying(64) NOT NULL,
                "tokenHash" character varying(64) NOT NULL,
                "prefix" character varying(16) NOT NULL,
                "scope" character varying(16) NOT NULL DEFAULT 'read',
                "lastUsedAt" TIMESTAMP WITH TIME ZONE,
                "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_c587455266b5fa8dace7194caac" PRIMARY KEY ("id")
            )
        `);
    await queryRunner.query(`
            CREATE UNIQUE INDEX "IDX_cdac8e064e6e9c2e0835d1c1b8" ON "api_tokens" ("tokenHash")
        `);
    await queryRunner.query(`
            ALTER TABLE "api_tokens"
            ADD CONSTRAINT "FK_2a2ce819bd75cc0193bfb2692bd" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION
        `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            ALTER TABLE "api_tokens" DROP CONSTRAINT "FK_2a2ce819bd75cc0193bfb2692bd"
        `);
    await queryRunner.query(`
            DROP INDEX "public"."IDX_cdac8e064e6e9c2e0835d1c1b8"
        `);
    await queryRunner.query(`
            DROP TABLE "api_tokens"
        `);
  }
}
