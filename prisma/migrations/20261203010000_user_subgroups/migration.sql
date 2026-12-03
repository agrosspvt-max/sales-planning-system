CREATE TABLE "UserSubgroup" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserSubgroup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "UserSubgroupMember" (
    "subgroupId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "UserSubgroupMember_pkey" PRIMARY KEY ("subgroupId", "userId")
);

CREATE UNIQUE INDEX "UserSubgroup_groupId_nameKey_key" ON "UserSubgroup"("groupId", "nameKey");
CREATE INDEX "UserSubgroupMember_userId_idx" ON "UserSubgroupMember"("userId");

ALTER TABLE "UserSubgroup" ADD CONSTRAINT "UserSubgroup_groupId_fkey"
    FOREIGN KEY ("groupId") REFERENCES "UserGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UserSubgroupMember" ADD CONSTRAINT "UserSubgroupMember_subgroupId_fkey"
    FOREIGN KEY ("subgroupId") REFERENCES "UserSubgroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserSubgroupMember" ADD CONSTRAINT "UserSubgroupMember_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
