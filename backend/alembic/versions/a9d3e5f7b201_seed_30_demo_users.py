"""Seed 30 synthetic customer accounts without altering existing users.

Revision ID: a9d3e5f7b201
Revises: f4a2b7c9d601

The reserved .test email domain cannot receive real email. Each user receives an
independent, cryptographically random password, pre-hashed using Argon2id to match
the app's pwdlib Argon2 verifier. Plaintext credentials are NOT in this migration;
they must be stored separately and privately by the project owner.
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "a9d3e5f7b201"
down_revision = "f4a2b7c9d601"
branch_labels = None
depends_on = None

# Stable identities allow collision checks and safe downgrade verification.
# These are test identities, not actual customers or independently verified users.
_NAMES = (
    "Алексей Морозов",
    "Иван Соколов",
    "Михаил Волков",
    "Дмитрий Кузнецов",
    "Артём Попов",
    "Никита Лебедев",
    "Максим Крылов",
    "Егор Новиков",
    "Андрей Зайцев",
    "Кирилл Орлов",
    "Сергей Фёдоров",
    "Павел Воронов",
    "Владимир Миронов",
    "Роман Беляев",
    "Илья Громов",
    "Денис Алексеев",
    "Тимофей Ковалёв",
    "Александр Гусев",
    "Олег Николаев",
    "Глеб Макаров",
    "Елена Смирнова",
    "Анна Петрова",
    "Мария Иванова",
    "Ольга Соколова",
    "Анастасия Павлова",
    "Екатерина Козлова",
    "Дарья Фролова",
    "Полина Захарова",
    "Виктория Тихонова",
    "София Андреева",
)

_IDENTITIES = tuple(
    (f"pcdemo_{i:02d}", f"pcdemo_{i:02d}@example.test", name)
    for i, name in enumerate(_NAMES, start=1)
)

# Argon2id password hashes, generated from independent 192-bit random passwords.
# Plaintext credentials are delivered separately; NEVER commit them to GitHub.
_PASSWORD_HASHES = (
    "$argon2id$v=19$m=65536,t=3,p=4$aH9m2zREcgmxIBedpH0/TA$pNHfL3EeJRLKqjMApJzip5f7taAVSjZ5Uam5W1Bq1U0",
    "$argon2id$v=19$m=65536,t=3,p=4$OPT4xHwIE2z4x9fok4OJFw$Ar7BVXR/eiJ5TBnTsvOVEJFgIyNne6OyPcVF0Wa9JU8",
    "$argon2id$v=19$m=65536,t=3,p=4$XKKK/l8hbSllcZ5kIAmdCQ$9BmTGMXtOFIlxNpj5qpP+4wGOevHiC0ruPgaDqcmxPo",
    "$argon2id$v=19$m=65536,t=3,p=4$cof0kLdYv/w8eyNQrQTzEg$Sy4tcaxU9rr9BUyiZuP/Q82YTpDh2eAKeLxr11km4lw",
    "$argon2id$v=19$m=65536,t=3,p=4$l/6I6wAJ3defDxtG5WLhYw$kZXQ5nQ0qv2lwv5qYex1bamM8y9GPQQwKAaFDTH7ulQ",
    "$argon2id$v=19$m=65536,t=3,p=4$/2gHBFkh4GbjGS82loEaxw$C7lY+/6qaYW9zQaypdg5dRFCzV01yNXg4k3FALjWuzg",
    "$argon2id$v=19$m=65536,t=3,p=4$Lqcj6brd/Oy66r5InuvKmg$qmnryuFOFUk6lphoJoGFvD4xDqEWdWBcjoOsLnFTGFU",
    "$argon2id$v=19$m=65536,t=3,p=4$qEJTU0TFHi3IrPTmZr9qFA$s3gUeBtVBsBncxYv24mm5KgMPsOL2MedmpicOwhZHw0",
    "$argon2id$v=19$m=65536,t=3,p=4$LuyZx9GMYgJCVJpLwbWisg$97VxG2fGFkM6B7ca1tlHhPITEkfea8MiP16Q7AJuQFw",
    "$argon2id$v=19$m=65536,t=3,p=4$waSP87lxjJQz4X6zRwBxGQ$NJiF6VsuJLhqSzK3qaf1vE5LTCsBMqUb6FZn+hFnJFY",
    "$argon2id$v=19$m=65536,t=3,p=4$yruyP/SmF1UvzmZFu0X8BA$tbNrXPii9wQLE/T1u/M6f67KBIfpGP5ROY8BTIrInQM",
    "$argon2id$v=19$m=65536,t=3,p=4$UBWorbn9/NjctQxtQcqFCg$xfryrWWye91SP3vfaEO3zRYa4bJT58V3hrLr8jPFoao",
    "$argon2id$v=19$m=65536,t=3,p=4$5vo/W2+TcTrYO+GPrgmubQ$dEkxuybedjZCZIVwkoEVCBrTrF8uCEzM2vqtOrxvApI",
    "$argon2id$v=19$m=65536,t=3,p=4$+UpAqh6Ww4inCDmhkfPkvA$IjwNkbdnupcCTrB32gdloPTULNyAeZru2+PEou9aB1w",
    "$argon2id$v=19$m=65536,t=3,p=4$JpGnBeIKbUG5XWoaFgE5HA$uHfLnJOGwEAXTqFzpt75XPA4SD1jHlr2huIJXVfnjHY",
    "$argon2id$v=19$m=65536,t=3,p=4$eEcLUOmkub+b4gq8R9NvLA$8PsSyNBFitCuAoGip+DiLa2w6jichUV8jylD6YbaSW0",
    "$argon2id$v=19$m=65536,t=3,p=4$o+5gFKlbMtn7bq9r0/D0TA$hhWddIN26dDhl+yO7j8WHV0v7GZnda7GAsXgTrDk4b0",
    "$argon2id$v=19$m=65536,t=3,p=4$nEXWZqPr/awEO7sGP7p6sQ$94l6JoiYBqhq7FDYny46gJOvuIBc/b8/UYS4WIEhBD4",
    "$argon2id$v=19$m=65536,t=3,p=4$wIIzDoruJEbRXgZP5FgnDw$LRyOuv+5gU+zvuKEOwtRlTZCt1U6Femc0aTvybMSrUI",
    "$argon2id$v=19$m=65536,t=3,p=4$n3jAgwdNzDF0P+Xb6PI16A$SnquMdQqYL3EHYiK+bmifLRFyIy2veT48zN3oUJCecI",
    "$argon2id$v=19$m=65536,t=3,p=4$Zt3w8FL+CJbFTkzZs73wsA$V0mO8h/0n1ppDm+EBhQxQEC2JRCh7rkV0VI2VFsVWTM",
    "$argon2id$v=19$m=65536,t=3,p=4$3yyGuewnIlKkru97iMpz0Q$bTz4fbsMDvJOwrx1d050C+ubRioMvTPbLdZutna14Bs",
    "$argon2id$v=19$m=65536,t=3,p=4$vv4MIinqVtB26tDlXqFhXQ$hta+i4MFa2H8vljcaGm4BNgun6GdbBzOOiBxUl2jKQo",
    "$argon2id$v=19$m=65536,t=3,p=4$URNXOE8H/vHwA56lNZzbOA$tWDfYeJseBCY7ytnUiFf6O1Iq371dTbv7w5rGFprdYY",
    "$argon2id$v=19$m=65536,t=3,p=4$ayt+iJMecWcwjB7FcbI3Tw$ef+d98iIijMg29iV3nePbtTPt3TFJThvIt8NzkZSA2M",
    "$argon2id$v=19$m=65536,t=3,p=4$wflyDzayEAzMN93yhn/nOg$Dy1LTwPP4aPR8uQuTL2mnCPaQH32dVA0Y8zvH1X98zI",
    "$argon2id$v=19$m=65536,t=3,p=4$tWxRGvFL2DAcP0hFs1W+Qw$42LELKUnlJZg7Z7LGDLiveYOT6qV3Wv7z/ppHO96+hQ",
    "$argon2id$v=19$m=65536,t=3,p=4$22fAl1Aiwv7NT8sxRFQ3bA$7Ts2MHDExWNf3S292bPpVaZs5BfhLLU0NrIoG7C6txU",
    "$argon2id$v=19$m=65536,t=3,p=4$D/AgfLi05BVk63Yjfm+oAQ$dMj5eREyA5OLX3u0+fKAyaJKlW5EPfurPDmOlA1AhBs",
    "$argon2id$v=19$m=65536,t=3,p=4$8/k7fnEfXSxRHPE/9ZIPmQ$GCYLquL/lEODBs132sg0+mLbcG9UUwUOiovBzwTX/zo",
)

_users = sa.table(
    "users",
    sa.column("id", sa.BigInteger()),
    sa.column("username", sa.String(64)),
    sa.column("email", sa.String(254)),
    sa.column("display_name", sa.String(120)),
    sa.column("password_hash", sa.Text()),
    sa.column("avatar_url", sa.Text()),
    sa.column("role", sa.String(16)),
    sa.column("status", sa.String(16)),
)


def upgrade() -> None:
    if op.get_context().as_sql:
        raise RuntimeError("The seed migration must run online, not with --sql.")

    bind = op.get_bind()
    usernames = {username for username, _, _ in _IDENTITIES}
    emails = {email for _, email, _ in _IDENTITIES}
    occupied = bind.execute(
        sa.select(_users.c.username, _users.c.email).where(
            sa.or_(
                sa.func.lower(_users.c.username).in_(usernames),
                sa.func.lower(_users.c.email).in_(emails),
            )
        )
    ).first()
    if occupied is not None:
        raise RuntimeError(
            "At least one seed username/email already exists; "
            "nothing was inserted. Resolve the collision manually."
        )

    rows = [
        {
            "username": username,
            "email": email,
            "display_name": name,
            "password_hash": password_hash,
            "avatar_url": None,
            "role": "user",
            "status": "active",
        }
        for (username, email, name), password_hash in zip(
            _IDENTITIES, _PASSWORD_HASHES, strict=True
        )
    ]
    bind.execute(sa.insert(_users), rows)


def downgrade() -> None:
    """Only delete untouched seed accounts; never cascade-delete user activity."""
    if op.get_context().as_sql:
        raise RuntimeError("Safe seed downgrade requires an online dependency check.")

    bind = op.get_bind()
    usernames = [identity[0] for identity in _IDENTITIES]
    rows = bind.execute(
        sa.select(
            _users.c.id,
            _users.c.username,
            _users.c.email,
            _users.c.display_name,
            _users.c.role,
            _users.c.status,
            _users.c.avatar_url,
        )
        .where(_users.c.username.in_(usernames))
        .with_for_update()
    ).all()
    expected = {username: (email, name) for username, email, name in _IDENTITIES}
    if len(rows) != len(_IDENTITIES) or any(
        (row.email, row.display_name) != expected.get(row.username)
        or row.role != "user"
        or row.status != "active"
        or row.avatar_url is not None
        for row in rows
    ):
        raise RuntimeError("Seed accounts were changed or removed; refusing downgrade.")

    user_ids = [row.id for row in rows]
    for table, column in (
        ("orders", "user_id"),
        ("reviews", "user_id"),
        ("auth_sessions", "user_id"),
        ("favorites", "user_id"),
        ("saved_builds", "user_id"),
        ("carts", "user_id"),
        ("site_events", "actor_user_id"),
    ):
        dependency = sa.table(table, sa.column(column, sa.BigInteger()))
        referenced = bind.scalar(
            sa.select(sa.literal(1))
            .select_from(dependency)
            .where(dependency.c[column].in_(user_ids))
            .limit(1)
        )
        if referenced is not None:
            raise RuntimeError(
                f"Seed accounts have dependent data in {table}; "
                "downgrade cancelled to prevent data loss."
            )

    deleted = bind.execute(sa.delete(_users).where(_users.c.id.in_(user_ids)))
    if deleted.rowcount != len(_IDENTITIES):
        raise RuntimeError(
            "The seed changed during downgrade; transaction must roll back."
        )
