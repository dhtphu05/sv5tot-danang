BEGIN;
SET LOCAL lock_timeout = '5s';

-- The hub owns the review unit. Its institution record is separate from the nine members.
INSERT INTO "Institution" ("id", "code", "officialName", "shortName", "group", "updatedAt")
VALUES ('inst-udn', 'UDN', 'Đại học Đà Nẵng', 'Đại học Đà Nẵng', 'UD_MEMBER_UNIVERSITY', NOW())
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "Institution" ("id", "code", "officialName", "shortName", "group", "updatedAt")
VALUES
    ('inst-due', 'DUE', 'Trường Đại học Kinh tế - Đại học Đà Nẵng', 'ĐH Kinh tế - ĐHĐN', 'UD_MEMBER_UNIVERSITY', NOW()),
    ('inst-dut', 'DUT', 'Trường Đại học Bách khoa - Đại học Đà Nẵng', 'ĐH Bách khoa - ĐHĐN', 'UD_MEMBER_UNIVERSITY', NOW()),
    ('inst-ued', 'UED', 'Trường Đại học Sư phạm - Đại học Đà Nẵng', 'ĐH Sư phạm - ĐHĐN', 'UD_MEMBER_UNIVERSITY', NOW()),
    ('inst-ufl', 'UFL', 'Trường Đại học Ngoại ngữ - Đại học Đà Nẵng', 'ĐH Ngoại ngữ - ĐHĐN', 'UD_MEMBER_UNIVERSITY', NOW()),
    ('inst-ute', 'UTE', 'Trường Đại học Sư phạm Kỹ thuật - Đại học Đà Nẵng', 'ĐH Sư phạm Kỹ thuật - ĐHĐN', 'UD_MEMBER_UNIVERSITY', NOW()),
    ('inst-vku', 'VKU', 'Trường Đại học CNTT & TT Việt - Hàn, Đại học Đà Nẵng', 'ĐH CNTT & TT Việt - Hàn', 'UD_MEMBER_UNIVERSITY', NOW()),
    ('inst-smp', 'SMP', 'Trường Y Dược, Đại học Đà Nẵng', 'Trường Y Dược - ĐHĐN', 'UD_MEMBER_UNIVERSITY', NOW()),
    ('inst-vnuk', 'VNUK', 'Viện Nghiên cứu và Đào tạo Việt - Anh, Đại học Đà Nẵng', 'Viện NC&ĐT Việt - Anh', 'UD_MEMBER_UNIVERSITY', NOW()),
    ('inst-udck', 'UDCK', 'Phân hiệu Đại học Đà Nẵng tại Kon Tum', 'Phân hiệu ĐHĐN tại Kon Tum', 'UD_MEMBER_UNIVERSITY', NOW())
ON CONFLICT ("id") DO UPDATE SET
    "code" = EXCLUDED."code",
    "officialName" = EXCLUDED."officialName",
    "group" = EXCLUDED."group",
    "updatedAt" = NOW()
WHERE ("Institution"."code", "Institution"."officialName", "Institution"."group")
    IS DISTINCT FROM (EXCLUDED."code", EXCLUDED."officialName", EXCLUDED."group");

INSERT INTO "SchoolReviewUnit" ("id", "institutionId", "code", "officialName", "shortName", "unitType", "updatedAt")
VALUES ('unit-udn', 'inst-udn', 'SRU-UDN', 'Đại học Đà Nẵng', 'ĐH Đà Nẵng (09 cơ sở thành viên)', 'BAN_THU_KY', NOW())
ON CONFLICT ("id") DO UPDATE SET
    "shortName" = EXCLUDED."shortName",
    "updatedAt" = NOW()
WHERE "SchoolReviewUnit"."shortName" = 'ĐH Đà Nẵng (08 trường thành viên)';

INSERT INTO "FacultyDepartment" ("id", "institutionId", "schoolReviewUnitId", "code", "name", "updatedAt")
VALUES
    ('fac-smp-y', 'inst-smp', 'unit-udn', 'SMP_Y', 'Khoa Y', NOW()),
    ('fac-smp-rhm', 'inst-smp', 'unit-udn', 'SMP_RHM', 'Khoa Răng - Hàm - Mặt', NOW()),
    ('fac-smp-duoc', 'inst-smp', 'unit-udn', 'SMP_DUOC', 'Khoa Dược', NOW()),
    ('fac-smp-ddktyh', 'inst-smp', 'unit-udn', 'SMP_DD_KTYH', 'Khoa Điều dưỡng và Kỹ thuật y học', NOW())
ON CONFLICT ("institutionId", "code") DO NOTHING;

COMMIT;
