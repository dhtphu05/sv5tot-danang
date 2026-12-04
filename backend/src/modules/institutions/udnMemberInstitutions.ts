export const UDN_MEMBER_INSTITUTIONS = [
  {
    id: 'inst-due',
    code: 'DUE',
    officialName: 'Trường Đại học Kinh tế - Đại học Đà Nẵng',
    shortName: 'ĐH Kinh tế - ĐHĐN',
    legacyNames: ['Trường Đại học Kinh tế – Đại học Đà Nẵng'],
  },
  {
    id: 'inst-dut',
    code: 'DUT',
    officialName: 'Trường Đại học Bách khoa - Đại học Đà Nẵng',
    shortName: 'ĐH Bách khoa - ĐHĐN',
    legacyNames: ['Trường Đại học Bách khoa – Đại học Đà Nẵng'],
  },
  {
    id: 'inst-ued',
    code: 'UED',
    officialName: 'Trường Đại học Sư phạm - Đại học Đà Nẵng',
    shortName: 'ĐH Sư phạm - ĐHĐN',
    legacyNames: ['Trường Đại học Sư phạm – Đại học Đà Nẵng'],
  },
  {
    id: 'inst-ufl',
    code: 'UFL',
    officialName: 'Trường Đại học Ngoại ngữ - Đại học Đà Nẵng',
    shortName: 'ĐH Ngoại ngữ - ĐHĐN',
    legacyNames: ['Trường Đại học Ngoại ngữ – Đại học Đà Nẵng', 'UFLS'],
  },
  {
    id: 'inst-ute',
    code: 'UTE',
    officialName: 'Trường Đại học Sư phạm Kỹ thuật - Đại học Đà Nẵng',
    shortName: 'ĐH Sư phạm Kỹ thuật - ĐHĐN',
    legacyNames: ['Trường Đại học Sư phạm Kỹ thuật – Đại học Đà Nẵng'],
  },
  {
    id: 'inst-vku',
    code: 'VKU',
    officialName: 'Trường Đại học CNTT & TT Việt - Hàn, Đại học Đà Nẵng',
    shortName: 'ĐH CNTT & TT Việt - Hàn',
    legacyNames: [
      'Trường Đại học Công nghệ Thông tin và Truyền thông Việt – Hàn – Đại học Đà Nẵng',
      'Trường Đại học Công nghệ Thông tin và Truyền thông Việt - Hàn, Đại học Đà Nẵng',
    ],
  },
  {
    id: 'inst-smp',
    code: 'SMP',
    officialName: 'Trường Y Dược, Đại học Đà Nẵng',
    shortName: 'Trường Y Dược - ĐHĐN',
    legacyNames: ['Trường Y Dược - Đại học Đà Nẵng', 'Khoa Y Dược - Đại học Đà Nẵng'],
  },
  {
    id: 'inst-vnuk',
    code: 'VNUK',
    officialName: 'Viện Nghiên cứu và Đào tạo Việt - Anh, Đại học Đà Nẵng',
    shortName: 'Viện NC&ĐT Việt - Anh',
    legacyNames: ['Viện Nghiên cứu và Đào tạo Việt – Anh – Đại học Đà Nẵng'],
  },
  {
    id: 'inst-udck',
    code: 'UDCK',
    officialName: 'Phân hiệu Đại học Đà Nẵng tại Kon Tum',
    shortName: 'Phân hiệu ĐHĐN tại Kon Tum',
    legacyNames: [],
  },
] as const;

export const UDN_MEMBER_INSTITUTION_IDS: readonly string[] = UDN_MEMBER_INSTITUTIONS.map(({ id }) => id);

export function normalizeInstitutionId(id: string): string {
  return id === 'inst-ufls' ? 'inst-ufl' : id;
}

export function getUdnMemberInstitution(id: string) {
  const canonicalId = normalizeInstitutionId(id);
  return UDN_MEMBER_INSTITUTIONS.find((member) => member.id === canonicalId);
}

export function normalizeInstitutionName(name: string): string {
  return name.toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/đ/g, 'd')
    .replace(/[–—]/g, '-')
    .trim();
}
