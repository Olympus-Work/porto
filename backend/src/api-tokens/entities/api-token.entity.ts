import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

/**
 * A long-lived, read-only credential for scripts and AI agents (MCP).
 *
 * Only the SHA-256 of the token is stored; the plaintext is shown once at
 * creation. Tokens are high-entropy random strings, so a fast hash is enough
 * (no password-style KDF needed). Revoking a token deletes the row.
 */
@Entity('api_tokens')
export class ApiToken {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: User;

  @Column({ length: 64 })
  name: string;

  /** Hex SHA-256 of the full token. */
  @Index({ unique: true })
  @Column({ length: 64 })
  tokenHash: string;

  /** First characters of the token, shown in the UI to tell tokens apart. */
  @Column({ length: 16 })
  prefix: string;

  @Column({ length: 16, default: 'read' })
  scope: string;

  @Column({ type: 'timestamptz', nullable: true })
  lastUsedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}
